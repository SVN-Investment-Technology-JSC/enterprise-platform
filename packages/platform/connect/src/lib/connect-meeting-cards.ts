import {
  CONNECT_MEETING_SYSTEM_EVENT,
  type ConnectMeetingCardKind,
  type ConnectMeetingCardMeta,
  type ConnectMeetingSession,
  type ConnectMeetingSystemEvent,
} from '@enterprise-platform/contracts-connect';

/**
 * Thẻ CUỘC HỌP trong hội thoại Connect (mẫu màn 14): tin `kind: 'system'`, `system_event = { type: 'connect.meeting', meeting }`. Không cần cột mới, không đổi ràng buộc
 * `kind` của bảng tin; bản app/web cũ gặp loại lạ thì hiện `body` đã viết đủ ý (giờ tuyệt đối theo giờ Việt Nam, không dùng "Hôm nay").
 */

/** Dòng `connect_schema.meetings` (đủ để dựng thẻ). */
export interface MeetingCardSource {
  readonly id: string;
  readonly title: string;
  readonly scheduled_at: Date | string;
  readonly end_at: Date | string;
  readonly created_by_name: string;
  readonly crm_order_id: string | null;
}

const iso = (value: Date | string): string => new Date(value).toISOString();

/** "14:00–15:00 26/12/2026" (giờ Việt Nam). */
export function absoluteMeetingTime(scheduledAt: Date | string, endAt: Date | string): string {
  const offset = 7 * 3_600_000;
  const s = new Date(new Date(scheduledAt).getTime() + offset);
  const e = new Date(new Date(endAt).getTime() + offset);
  const two = (n: number) => String(n).padStart(2, '0');
  const hm = (d: Date) => `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
  return `${hm(s)}–${hm(e)} ${two(s.getUTCDate())}/${two(s.getUTCMonth() + 1)}/${s.getUTCFullYear()}`;
}

export function meetingCardMeta(
  card: ConnectMeetingCardKind,
  meeting: MeetingCardSource,
  extra: { readonly participantCount: number; readonly orderCode?: string | null; readonly session?: ConnectMeetingSession | null },
): ConnectMeetingCardMeta {
  return {
    card,
    meetingId: meeting.id,
    title: meeting.title,
    scheduledAt: iso(meeting.scheduled_at),
    endAt: iso(meeting.end_at),
    participantCount: extra.participantCount,
    createdByName: meeting.created_by_name,
    order: meeting.crm_order_id ? { id: meeting.crm_order_id, code: extra.orderCode ?? null } : null,
    ...(card === 'summary' ? { session: extra.session ?? null } : {}),
  };
}

export function meetingSystemEvent(meta: ConnectMeetingCardMeta): ConnectMeetingSystemEvent {
  return { type: CONNECT_MEETING_SYSTEM_EVENT, meeting: meta };
}

/** Chữ dự phòng của thẻ (bản cũ, xem trước dòng cuối, thông báo đẩy). */
export function meetingCardBody(meta: ConnectMeetingCardMeta): string {
  const when = absoluteMeetingTime(meta.scheduledAt, meta.endAt);
  const order = meta.order?.code ? ` · Đơn ${meta.order.code}` : '';
  if (meta.card === 'reminder') return `⏰ Sắp đến giờ họp: ${meta.title} · ${when}${order}`.slice(0, 4000);
  if (meta.card === 'cancelled') return `Đã huỷ cuộc họp: ${meta.title} · ${when}`.slice(0, 4000);
  if (meta.card === 'summary' && meta.session) {
    const s = meta.session;
    const people = s.attendees.map((a) => a.name).join(', ');
    return `📝 Biên bản họp: ${meta.title} · ${absoluteMeetingTime(s.startedAt, s.endedAt)} (${s.durationMinutes} phút) · ${s.attendees.length} người tham gia${people ? `: ${people}` : ''}${order}`.slice(0, 4000);
  }
  return `📹 Mời họp online: ${meta.title} · ${when} · ${meta.participantCount} người tham gia${order}`.slice(0, 4000);
}

/** Mã đơn hàng CRM (đọc phòng thủ: tenant chưa bật CRM thì null). */
export async function orderCodeOf(db: { query<R>(text: string, values?: unknown[]): Promise<{ rows: R[] }> }, orderId: string | null): Promise<string | null> {
  if (!orderId) return null;
  const ready = (await db.query<{ ready: boolean }>(`SELECT to_regclass('crm_schema.sales_orders') IS NOT NULL AS ready`)).rows[0]?.ready === true;
  if (!ready) return null;
  return (await db.query<{ code: string | null }>(`SELECT code FROM crm_schema.sales_orders WHERE id = $1`, [orderId])).rows[0]?.code ?? null;
}

/** Một https link hợp lệ (biên bản: link ghi hình do nhân viên dán), không thì null. */
export function httpsUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value.length > 1000) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

interface PeopleDb {
  query<R>(text: string, values?: unknown[]): Promise<{ rows: R[] }>;
}

/**
 * Người được mời của một cuộc họp Connect: người tổ chức (nhân viên chủ phòng), nhân viên được mời (`chat_schema.meeting_participants`, 0060) và khách đang hoạt động
 * của hội thoại. Bảng người tham gia của chat chưa có thì chỉ người tổ chức + khách.
 */
export async function meetingPeople(
  db: PeopleDb,
  meeting: { readonly room_meeting_id: string; readonly conversation_id: string },
): Promise<{ type: 'staff' | 'customer'; id: string; name: string }[]> {
  const owner = (await db.query<{ created_by: string }>(`SELECT created_by::text AS created_by FROM chat_schema.meetings WHERE id = $1`, [meeting.room_meeting_id])).rows[0]?.created_by;
  const hasParticipants = (await db.query<{ ready: boolean }>(`SELECT to_regclass('chat_schema.meeting_participants') IS NOT NULL AS ready`)).rows[0]?.ready === true;
  const invited = hasParticipants
    ? (await db.query<{ user_id: string }>(`SELECT user_id::text AS user_id FROM chat_schema.meeting_participants WHERE meeting_id = $1 ORDER BY added_at`, [meeting.room_meeting_id])).rows.map((r) => r.user_id)
    : [];
  const staffIds = [...new Set([...(owner ? [owner] : []), ...invited].map((id) => id.toLowerCase()))];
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
  const customers = (
    await db.query<{ id: string; display_name: string }>(
      `SELECT ca.id::text AS id, ca.display_name FROM connect_schema.participants p JOIN connect_schema.customer_accounts ca ON ca.id = p.participant_id
        WHERE p.conversation_id = $1 AND p.participant_type = 'customer' AND p.left_at IS NULL AND ca.status = 'active' AND ca.joined_at IS NOT NULL ORDER BY p.joined_at LIMIT 100`,
      [meeting.conversation_id],
    )
  ).rows;
  return [
    ...staffIds.map((id) => ({ type: 'staff' as const, id, name: names.get(id) ?? 'Nhân viên' })),
    ...customers.map((c) => ({ type: 'customer' as const, id: c.id.toLowerCase(), name: c.display_name })),
  ];
}
