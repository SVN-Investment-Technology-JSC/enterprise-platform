import { randomUUID } from 'node:crypto';
import {
  CONNECT_CONVERSATION_CHANGED_EVENT,
  CONNECT_MESSAGE_SENT_EVENT,
  CONNECT_NOTICE_EVENT,
  CONNECT_SOURCE,
  type ConnectMeetingPerson,
  type ConnectMeetingSession,
  type ConnectMessageSentPayload,
  type ConnectNoticePayload,
} from '@enterprise-platform/contracts-connect';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import type { ConnectMeetingRoomEndedPayload, ConnectMeetingRoomParticipant } from '@enterprise-platform/contracts-realtime';
import { messageCipher } from '@enterprise-platform/platform-chat/message-crypto';
import { previewSet, sealMessageBody } from './connect-crypto.js';
import { readCallSettings } from './connect-call-settings.js';
import { writeCrmActivity } from './connect-call-log.js';
import type { ConnectCallDb, ConnectCallPool } from './connect-call-message.js';
import { absoluteMeetingTime, meetingCardBody, meetingCardMeta, meetingPeople, meetingSystemEvent, orderCodeOf, type MeetingCardSource } from './connect-meeting-cards.js';

/**
 * Việc NỀN của họp online với khách (worker): (1) phòng họp đóng → ghi phiên họp, thẻ "📝 Biên bản họp" vào hội thoại và hoạt động "Gặp mặt" lên hồ sơ khách CRM;
 * (2) nhắc trước giờ họp (mỗi 30 giây quét, `meeting_reminder_minutes` của công ty). Chạy lại / nhiều worker cùng lúc đều an toàn: phiên idempotent theo
 * (cuộc họp, callId), nhắc khoá dòng `FOR UPDATE SKIP LOCKED` và đánh dấu `reminded_at` cùng giao dịch với tin + outbox.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Phiên họp ngắn hơn chừng này mà chỉ một người (mở nhầm, vào thử) thì không ghi biên bản. */
export const TRIVIAL_SESSION_MS = 60_000;
const MAX_REMINDERS_PER_SWEEP = 100;

interface MeetingRow extends MeetingCardSource {
  readonly room_meeting_id: string;
  readonly conversation_id: string;
  readonly created_by_type: 'staff' | 'customer';
  readonly created_by_id: string;
  readonly kind: 'direct' | 'group';
  readonly conversation_title: string | null;
}

const MEETING_COLUMNS = `m.id, m.room_meeting_id, m.conversation_id, m.crm_order_id, m.title, m.scheduled_at, m.end_at, m.created_by_type, m.created_by_id, m.created_by_name,
  c.kind, c.title AS conversation_title`;

export async function connectMeetingsReady(db: Pick<ConnectCallDb, 'query'>): Promise<boolean> {
  const row = (await db.query<{ ready: boolean }>(`SELECT to_regclass('connect_schema.meeting_sessions') IS NOT NULL AS ready`)).rows[0];
  return row?.ready === true;
}

/** Đọc sự kiện `connect.meeting.room_ended` (sai dạng → null). */
export function parseConnectMeetingRoomEnded(raw: unknown): ConnectMeetingRoomEndedPayload | null {
  const p = (typeof raw === 'object' && raw !== null ? raw : null) as Record<string, unknown> | null;
  if (!p) return null;
  const uuid = (v: unknown) => (typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : null);
  const iso = (v: unknown) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);
  const meetingId = uuid(p['meetingId']);
  const callId = uuid(p['callId']);
  const startedAt = iso(p['startedAt']);
  const endedAt = iso(p['endedAt']);
  if (!meetingId || !callId || !startedAt || !endedAt) return null;
  const participants = (Array.isArray(p['participants']) ? p['participants'] : [])
    .map((raw): ConnectMeetingRoomParticipant | null => {
      const item = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
      const id = uuid(item['id']);
      const type = item['type'] === 'customer' || item['type'] === 'guest' || item['type'] === 'staff' ? item['type'] : null;
      if (!id || !type) return null;
      const joinedAt = iso(item['joinedAt']);
      const leftAt = iso(item['leftAt']);
      return { type, id, ...(typeof item['name'] === 'string' ? { name: item['name'].slice(0, 80) } : {}), ...(joinedAt ? { joinedAt } : {}), ...(leftAt ? { leftAt } : {}) };
    })
    .filter((x): x is ConnectMeetingRoomParticipant => x !== null)
    .slice(0, 200);
  return { meetingId, callId, title: typeof p['title'] === 'string' ? p['title'].slice(0, 120) : '', startedAt, endedAt, participants };
}

async function outbox(db: ConnectCallDb, tenantId: string, type: string, conversationId: string, payload: unknown): Promise<void> {
  const event = createIntegrationEvent({ id: randomUUID(), type, tenantId, source: CONNECT_SOURCE, correlationId: conversationId, payload });
  await db.query(
    `INSERT INTO integration_schema.outbox_events (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, 'connect-conversation', $2, $3, 1, $4::jsonb, $5)`,
    [event.id, conversationId, event.type, JSON.stringify(event), event.occurredAt],
  );
}

/** Ghi một tin hệ thống mang thẻ cuộc họp (người gửi "hệ thống") và cập nhật dòng cuối của hội thoại. */
async function insertCard(db: ConnectCallDb, conversationId: string, body: string, systemEvent: unknown): Promise<{ id: string; created_at: Date }> {
  const cipher = await messageCipher(db);
  const row = (
    await db.query<{ id: string; created_at: Date }>(
      `INSERT INTO connect_schema.messages (conversation_id, sender_type, sender_id, sender_name, body, kind, system_event)
       VALUES ($1, 'system', NULL, 'Họp online', $2, 'system', $3::jsonb) RETURNING id, created_at`,
      [conversationId, sealMessageBody(cipher, body, 'system').body, JSON.stringify(systemEvent)],
    )
  ).rows[0]!;
  const preview = previewSet(cipher, body, 3);
  await db.query(`UPDATE connect_schema.conversations SET last_message_at = $2, ${preview.sql}, updated_at = now() WHERE id = $1`, [conversationId, row.created_at, ...preview.values]);
  return row;
}

async function transaction<T>(pool: ConnectCallPool, work: (db: ConnectCallDb) => Promise<T>): Promise<T> {
  const client = pool.connect ? await pool.connect() : null;
  const db: ConnectCallDb = client ?? pool;
  try {
    await db.query('BEGIN');
    const result = await work(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client?.release();
  }
}

/** Người đã vào phiên họp (nhân viên tra tên trong danh bạ; khách/khách mời lấy tên tự đặt). */
async function attendeesOf(db: ConnectCallDb, participants: readonly ConnectMeetingRoomParticipant[]): Promise<ConnectMeetingPerson[]> {
  const staffIds = [...new Set(participants.filter((p) => p.type === 'staff').map((p) => p.id))];
  const names = staffIds.length
    ? new Map(
        (
          await db.query<{ id: string; name: string }>(
            `SELECT id::text AS id, coalesce(nullif(btrim(full_name), ''), email, 'Nhân viên') AS name FROM core_schema.users WHERE id = ANY($1::uuid[])`,
            [staffIds],
          )
        ).rows.map((r) => [r.id.toLowerCase(), r.name] as const),
      )
    : new Map<string, string>();
  const seen = new Set<string>();
  const out: ConnectMeetingPerson[] = [];
  for (const p of participants) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    if (p.type === 'staff') out.push({ type: 'staff', id: p.id, name: names.get(p.id) ?? 'Nhân viên' });
    else out.push({ type: 'customer', id: p.id, name: p.type === 'guest' ? `${p.name ?? 'Khách'} (khách mời)` : (p.name ?? 'Khách hàng') });
  }
  return out;
}

export type ConnectMeetingSessionResult = 'created' | 'duplicate' | 'skipped';

/**
 * Phòng họp bằng link vừa đóng (`connect.meeting.room_ended`): chỉ làm khi cuộc họp gắn một hội thoại Connect. Ghi phiên (idempotent), thẻ "Biên bản họp" (khi công ty bật
 * `meeting_summary_card`), cập nhật `last_session`, và yêu cầu CRM ghi hoạt động "Gặp mặt" cho khách hàng CRM của khách trong hội thoại (khi bật `crm_activity_enabled`).
 * Phiên vô nghĩa (dưới 1 phút, một người) bỏ qua.
 */
export async function recordConnectMeetingSession(pool: ConnectCallPool, tenantId: string, payload: ConnectMeetingRoomEndedPayload): Promise<ConnectMeetingSessionResult> {
  if (!(await connectMeetingsReady(pool))) return 'skipped';
  const linked = (await pool.query<{ id: string }>(`SELECT id FROM connect_schema.meetings WHERE room_meeting_id = $1`, [payload.meetingId])).rows[0];
  if (!linked) return 'skipped';
  const durationMs = Date.parse(payload.endedAt) - Date.parse(payload.startedAt);
  // realtime-api chỉ gửi người đã vào phòng.
  const joined = payload.participants;
  if (durationMs < TRIVIAL_SESSION_MS && new Set(joined.map((p) => p.id)).size <= 1) return 'skipped';
  return transaction(pool, async (db) => {
    const meeting = (
      await db.query<MeetingRow>(
        `SELECT ${MEETING_COLUMNS} FROM connect_schema.meetings m JOIN connect_schema.conversations c ON c.id = m.conversation_id WHERE m.id = $1 FOR UPDATE OF m`,
        [linked.id],
      )
    ).rows[0];
    if (!meeting) return 'skipped';
    const attendees = await attendeesOf(db, joined);
    const session: ConnectMeetingSession = {
      startedAt: payload.startedAt,
      endedAt: payload.endedAt,
      durationMinutes: Math.max(1, Math.round(Math.max(0, durationMs) / 60_000)),
      attendees,
      minutes: null,
      recordingUrl: null,
    };
    const inserted = await db.query(
      `INSERT INTO connect_schema.meeting_sessions (meeting_id, call_id, started_at, ended_at, attendees) VALUES ($1, $2, $3, $4, $5::jsonb)
       ON CONFLICT (meeting_id, call_id) DO NOTHING RETURNING call_id`,
      [meeting.id, payload.callId, payload.startedAt, payload.endedAt, JSON.stringify(attendees)],
    );
    if (!inserted.rows[0]) return 'duplicate';
    const settings = await readCallSettings(db);
    const people = await meetingPeople(db, meeting);
    const customerIds = people.filter((p) => p.type === 'customer').map((p) => p.id);
    let messageId: string | null = null;
    if (settings.meetingSummaryCard) {
      const meta = meetingCardMeta('summary', meeting, { participantCount: people.length, orderCode: await orderCodeOf(db, meeting.crm_order_id), session });
      const row = await insertCard(db, meeting.conversation_id, meetingCardBody(meta), meetingSystemEvent(meta));
      messageId = row.id;
      await db.query(`UPDATE connect_schema.meeting_sessions SET message_id = $3 WHERE meeting_id = $1 AND call_id = $2`, [meeting.id, payload.callId, row.id]);
      await outbox(db, tenantId, CONNECT_CONVERSATION_CHANGED_EVENT, meeting.conversation_id, {
        conversationId: meeting.conversation_id,
        change: 'message',
        actorType: 'system',
        actorId: null,
        customerRecipientIds: customerIds,
      });
    }
    await db.query(
      `UPDATE connect_schema.meetings SET sessions_count = sessions_count + 1, last_session = $2::jsonb, updated_at = now() WHERE id = $1`,
      [meeting.id, JSON.stringify({ ...session, callId: payload.callId, messageId })],
    );
    if (settings.crmActivityEnabled) await requestMeetingActivity(db, tenantId, meeting, session, customerIds, payload.callId);
    return 'created';
  });
}

async function requestMeetingActivity(db: ConnectCallDb, tenantId: string, meeting: MeetingRow, session: ConnectMeetingSession, customerIds: readonly string[], callId: string): Promise<void> {
  if (customerIds.length === 0) return;
  const crm = (
    await db.query<{ crm_customer_id: string }>(
      `SELECT DISTINCT crm_customer_id::text AS crm_customer_id FROM connect_schema.customer_accounts WHERE id = ANY($1::uuid[]) AND crm_customer_id IS NOT NULL`,
      [customerIds],
    )
  ).rows.map((r) => r.crm_customer_id);
  if (crm.length === 0) return;
  const owner =
    meeting.created_by_type === 'staff'
      ? meeting.created_by_id
      : ((await db.query<{ created_by: string }>(`SELECT created_by::text AS created_by FROM chat_schema.meetings WHERE id = $1`, [meeting.room_meeting_id])).rows[0]?.created_by ?? null);
  if (!owner) return;
  await writeCrmActivity(db, tenantId, {
    kind: 'meeting',
    sourceId: `${meeting.id}:${callId}`,
    crmCustomerIds: crm.slice(0, 20),
    assigneeUserId: owner,
    subject: `Họp online ERP Connect: ${meeting.title} (${session.durationMinutes} phút)`.slice(0, 300),
    description: [
      `Thời gian: ${absoluteMeetingTime(session.startedAt, session.endedAt)}`,
      `Người tham gia: ${session.attendees.map((a) => a.name).join(', ')}`,
      meeting.conversation_title ? `Hội thoại: ${meeting.conversation_title}` : '',
    ]
      .filter(Boolean)
      .join('\n')
      .slice(0, 4000),
    occurredAt: session.endedAt,
    conversationId: meeting.conversation_id,
  });
}

/**
 * Nhắc trước giờ họp: cuộc họp chưa huỷ, chưa nhắc, sẽ bắt đầu trong `meeting_reminder_minutes` phút tới (0 = tắt). Mỗi cuộc: thẻ "⏰ Sắp đến giờ họp" trong hội thoại,
 * thông báo đẩy cho khách (`connect.notice`) và cho nhân viên được mời (`connect.message.sent`), đánh dấu `reminded_at`, tất cả trong một giao dịch.
 */
export async function sweepConnectMeetingReminders(pool: ConnectCallPool, tenantId: string, now: Date = new Date()): Promise<{ readonly reminders: number }> {
  if (!(await connectMeetingsReady(pool))) return { reminders: 0 };
  const settings = await readCallSettings(pool);
  if (settings.meetingReminderMinutes <= 0) return { reminders: 0 };
  return transaction(pool, async (db) => {
    const due = (
      await db.query<MeetingRow>(
        `SELECT ${MEETING_COLUMNS} FROM connect_schema.meetings m JOIN connect_schema.conversations c ON c.id = m.conversation_id
          WHERE m.cancelled_at IS NULL AND m.reminded_at IS NULL AND c.dissolved_at IS NULL
            AND m.scheduled_at > $1 AND m.scheduled_at <= $1::timestamptz + ($2 || ' minutes')::interval
          ORDER BY m.scheduled_at LIMIT ${MAX_REMINDERS_PER_SWEEP} FOR UPDATE OF m SKIP LOCKED`,
        [now, String(settings.meetingReminderMinutes)],
      )
    ).rows;
    for (const meeting of due) {
      const people = await meetingPeople(db, meeting);
      const meta = meetingCardMeta('reminder', meeting, { participantCount: people.length, orderCode: await orderCodeOf(db, meeting.crm_order_id) });
      const body = meetingCardBody(meta);
      const row = await insertCard(db, meeting.conversation_id, body, meetingSystemEvent(meta));
      const customerIds = people.filter((p) => p.type === 'customer').map((p) => p.id);
      const staffIds = people.filter((p) => p.type === 'staff').map((p) => p.id);
      await outbox(db, tenantId, CONNECT_CONVERSATION_CHANGED_EVENT, meeting.conversation_id, {
        conversationId: meeting.conversation_id,
        change: 'message',
        actorType: 'system',
        actorId: null,
        customerRecipientIds: customerIds,
      });
      if (customerIds.length > 0) {
        // Tin hệ thống không đẩy cho khách; việc đáng báo đi bằng `connect.notice` (cùng đường "được thêm vào nhóm").
        const notice: ConnectNoticePayload = { conversationId: meeting.conversation_id, kind: 'added', actorName: 'Họp online', groupTitle: meeting.kind === 'group' ? meeting.conversation_title : null, text: body.slice(0, 200), customerRecipientIds: customerIds };
        await outbox(db, tenantId, CONNECT_NOTICE_EVENT, meeting.conversation_id, notice);
      }
      if (staffIds.length > 0) {
        const message: ConnectMessageSentPayload = {
          conversationId: meeting.conversation_id,
          messageId: row.id,
          conversationKind: meeting.kind,
          conversationTitle: meeting.conversation_title,
          senderType: 'system',
          senderId: null,
          senderName: 'Họp online',
          excerpt: body.slice(0, 200),
          hasAttachments: false,
          customerRecipientIds: [],
          mentionedIds: [],
          staffRecipientIds: staffIds,
          recipientPermissions: [],
          deepLink: `/connect/${meeting.conversation_id}`,
        };
        await outbox(db, tenantId, CONNECT_MESSAGE_SENT_EVENT, meeting.conversation_id, message);
      }
      await db.query(`UPDATE connect_schema.meetings SET reminded_at = $2, updated_at = now() WHERE id = $1`, [meeting.id, now]);
    }
    return { reminders: due.length };
  });
}
