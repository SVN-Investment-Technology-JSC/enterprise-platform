import { randomBytes, randomUUID } from 'node:crypto';
import { CORE_MEETING_INVITED_EVENT, MEETING_CODE_ALPHABET, MEETING_CODE_LENGTH, type CoreMeetingInvitedPayload } from '@enterprise-platform/contracts-chat';
import {
  CONNECT_CONVERSATION_CHANGED_EVENT,
  CONNECT_NOTICE_EVENT,
  CONNECT_PERMISSIONS,
  CONNECT_SOURCE,
  type ConnectMeetingConfig,
  type ConnectMeetingList,
  type ConnectMeetingPerson,
  type ConnectMeetingSession,
  type ConnectMeetingStatus,
  type ConnectMeetingView,
  type ConnectNoticePayload,
  type CreateConnectMeetingBody,
  type UpdateConnectMeetingSessionBody,
} from '@enterprise-platform/contracts-connect';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { ConnectCallTenants } from './connect-call.service.js';
import { goiHopTablesReady, readCallSettings } from './connect-call-settings.js';
import type { ConnectChat } from './connect-chat.service.js';
import { customerViewer } from './connect-customer.service.js';
import type { ConnectDatabases, ConnectLimits, CustomerPrincipal } from './connect-deps.js';
import { httpsUrl, meetingCardBody, meetingCardMeta, meetingPeople, meetingSystemEvent, orderCodeOf } from './connect-meeting-cards.js';
import { requireUuid } from './connect-messaging.js';
import type { RateStore } from './connect-rate-limiter.js';
import { staffCan, type ConnectStaffService, type StaffPrincipal } from './connect-staff.service.js';
import * as store from './connect-store.js';

/** Khách tạo tối đa chừng này cuộc họp mỗi giờ (mỗi khách mỗi doanh nghiệp). */
export const CUSTOMER_MEETINGS_PER_HOUR = 10;
/** "Họp ngay" là cuộc họp bắt đầu trong chừng này; lên lịch thì giờ bắt đầu không được sớm hơn bây giờ quá chừng này (lệch đồng hồ). */
const START_SLACK_MS = 5 * 60_000;
const NOT_FOUND = 'Không tìm thấy cuộc họp.';

type MeetingRow = {
  readonly id: string;
  readonly room_meeting_id: string;
  readonly conversation_id: string;
  readonly crm_order_id: string | null;
  readonly title: string;
  readonly description: string | null;
  readonly scheduled_at: Date;
  readonly end_at: Date;
  readonly created_by_type: 'staff' | 'customer';
  readonly created_by_id: string;
  readonly created_by_name: string;
  readonly cancelled_at: Date | null;
  readonly last_session: (ConnectMeetingSession & { callId?: string; messageId?: string | null }) | null;
  readonly code: string;
  readonly conversation_title: string | null;
  readonly kind: 'direct' | 'group';
  readonly assigned_user_id: string | null;
};

const SELECT = `SELECT m.id, m.room_meeting_id, m.conversation_id, m.crm_order_id, m.title, m.description, m.scheduled_at, m.end_at, m.created_by_type, m.created_by_id,
        m.created_by_name, m.cancelled_at, m.last_session, cm.code, c.title AS conversation_title, c.kind, c.assigned_user_id
   FROM connect_schema.meetings m
   JOIN connect_schema.conversations c ON c.id = m.conversation_id
   JOIN chat_schema.meetings cm ON cm.id = m.room_meeting_id`;

/** Còn hiện trong danh sách: chưa huỷ và chưa quá 7 ngày sau giờ kết thúc; đã huỷ thì hiện thêm một ngày. */
const VISIBLE = `((m.cancelled_at IS NULL AND m.end_at > now() - interval '7 days') OR m.cancelled_at > now() - interval '1 day')`;

export function generateConnectMeetingCode(random: (size: number) => Uint8Array = randomBytes): string {
  const bytes = random(MEETING_CODE_LENGTH);
  let code = '';
  for (let index = 0; index < MEETING_CODE_LENGTH; index += 1) code += MEETING_CODE_ALPHABET[bytes[index]! & 31];
  return code;
}

/** Trạng thái theo giờ (phòng thật có người hay không do realtime-api giữ; đây là theo lịch). */
export function meetingStatus(row: Pick<MeetingRow, 'cancelled_at' | 'scheduled_at' | 'end_at'>, now: number): ConnectMeetingStatus {
  if (row.cancelled_at) return 'cancelled';
  if (now < new Date(row.scheduled_at).getTime()) return 'scheduled';
  if (now <= new Date(row.end_at).getTime()) return 'live';
  return 'ended';
}

/**
 * Quy tắc lên lịch (mẫu màn 14): "Họp ngay" khi `scheduledAt` vắng/null; lên lịch thì không sớm hơn bây giờ (cho lệch 5 phút) và không xa quá `maxScheduleDays` ngày (link
 * họp hết hạn sau 30 ngày không dùng); thời lượng 15–480 phút (vắng = mặc định của công ty); tên 1–120 ký tự (vắng = tên gợi ý).
 */
export function normalizeMeetingInput(
  body: CreateConnectMeetingBody | null | undefined,
  rules: { readonly maxScheduleDays: number; readonly defaultMinutes: number; readonly fallbackTitle: string },
  now: number,
): { title: string; description: string | null; scheduledAt: Date; endAt: Date; immediate: boolean } {
  const value = body ?? {};
  const rawTitle = typeof value.title === 'string' ? value.title.replace(/\s+/g, ' ').trim() : '';
  if (rawTitle.length > 120) throw new BadRequestException('Tên cuộc họp tối đa 120 ký tự.');
  const title = rawTitle || rules.fallbackTitle.slice(0, 120);
  const description = typeof value.description === 'string' && value.description.trim() ? value.description.trim().slice(0, 1000) : null;
  const immediate = value.scheduledAt === undefined || value.scheduledAt === null || value.scheduledAt === '';
  let start = now;
  if (!immediate) {
    const parsed = typeof value.scheduledAt === 'string' ? Date.parse(value.scheduledAt) : Number.NaN;
    if (!Number.isFinite(parsed)) throw new BadRequestException('Giờ họp không hợp lệ.');
    if (parsed < now - START_SLACK_MS) throw new BadRequestException('Giờ họp đã qua, hãy chọn giờ khác.');
    if (parsed > now + rules.maxScheduleDays * 86_400_000) throw new BadRequestException(`Chỉ lên lịch được trong ${rules.maxScheduleDays} ngày tới.`);
    start = parsed;
  }
  const minutesRaw = value.durationMinutes === undefined || value.durationMinutes === null ? rules.defaultMinutes : Number(value.durationMinutes);
  if (!Number.isInteger(minutesRaw) || minutesRaw < 15 || minutesRaw > 480) throw new BadRequestException('Thời lượng họp từ 15 đến 480 phút.');
  return { title, description, scheduledAt: new Date(start), endAt: new Date(start + minutesRaw * 60_000), immediate };
}

async function outbox(db: store.Db, tenantId: string, type: string, conversationId: string, payload: unknown): Promise<void> {
  const event = createIntegrationEvent({ id: randomUUID(), type, tenantId, source: CONNECT_SOURCE, correlationId: conversationId, payload });
  await db.query(
    `INSERT INTO integration_schema.outbox_events (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, 'connect-conversation', $2, $3, 1, $4::jsonb, $5)`,
    [event.id, conversationId, event.type, JSON.stringify(event), event.occurredAt],
  );
}

type Side = { readonly kind: 'staff'; readonly p: StaffPrincipal; readonly tenantCode: string } | { readonly kind: 'customer'; readonly c: CustomerPrincipal; readonly tenantCode: string };

/**
 * HỌP ONLINE với khách (mẫu màn 14). Phòng họp thật là cuộc họp bằng link của chat nội bộ (`chat_schema.meetings`): nhân viên vào `/meet/<mã>` như mọi cuộc họp (ghi âm,
 * chia sẻ màn hình, chat trong họp có sẵn); khách vào bằng thẻ khách qua realtime-api, chỉ vào được phòng của cuộc họp gắn hội thoại của mình. Cuộc họp gắn MỘT hội thoại
 * (và đơn hàng của hội thoại nếu có); lời mời / nhắc giờ / huỷ / biên bản là thẻ trong hội thoại. Khách tự tạo khi công ty bật `customerMeetingsEnabled`.
 */
export class ConnectMeetings {
  constructor(
    private readonly databases: ConnectDatabases,
    private readonly limits: ConnectLimits,
    private readonly chat: ConnectChat,
    private readonly staff: Pick<ConnectStaffService, 'chatFor'>,
    private readonly tenants: ConnectCallTenants,
    private readonly rates: RateStore | null,
    private readonly portalOrigin: string | null,
    private readonly meetingBaseUrl: string = (process.env['MEETING_PUBLIC_BASE_URL'] || 'https://erp.svndts.com').replace(/\/+$/, ''),
    private readonly now: () => number = Date.now,
  ) {}

  /* ------------------------------------------------------------- KHÁCH ------------------------------------------------------------- */

  async customerConfig(c: CustomerPrincipal): Promise<ConnectMeetingConfig> {
    const db = await this.databases.pool(c.tenantId);
    const settings = await readCallSettings(db);
    const enabled = (await goiHopTablesReady(db)) && (await this.featureOn(c.tenantId));
    return {
      enabled,
      customerCanCreate: enabled && settings.customerMeetingsEnabled,
      maxScheduleDays: settings.meetingMaxScheduleDays,
      defaultMinutes: settings.meetingDefaultMinutes,
      groupCallsEnabled: settings.groupCallsEnabled,
      customerAddPeople: settings.groupCallsEnabled && settings.customerAddPeople,
    };
  }

  async customerList(c: CustomerPrincipal, conversationId?: string): Promise<ConnectMeetingList> {
    const db = await this.databases.pool(c.tenantId);
    if (!(await goiHopTablesReady(db))) return { items: [] };
    const filter = conversationId ? requireUuid(conversationId, 'Mã hội thoại') : null;
    const rows = (
      await db.query<MeetingRow>(
        `${SELECT}
          WHERE m.conversation_id IN (SELECT conversation_id FROM connect_schema.participants WHERE participant_type = 'customer' AND participant_id = $1 AND left_at IS NULL)
            AND ($2::uuid IS NULL OR m.conversation_id = $2::uuid) AND ${VISIBLE}
          ORDER BY (m.cancelled_at IS NOT NULL OR m.end_at < now()), m.scheduled_at LIMIT 50`,
        [c.accountId, filter],
      )
    ).rows;
    const side = await this.customerSide(c);
    return { items: await Promise.all(rows.map((row: MeetingRow) => this.view(db, row, side))) };
  }

  async customerGet(c: CustomerPrincipal, id: string): Promise<ConnectMeetingView> {
    const db = await this.databases.pool(c.tenantId);
    const row = await this.customerRow(db, c, id);
    return this.view(db, row, await this.customerSide(c));
  }

  /** Khách "📹 Họp ngay" / "🗓 Lên lịch họp" với nhân viên của hội thoại. */
  async customerCreate(c: CustomerPrincipal, body: CreateConnectMeetingBody): Promise<ConnectMeetingView> {
    const db = await this.databases.pool(c.tenantId);
    await this.requireReady(db, c.tenantId);
    const settings = await readCallSettings(db);
    if (!settings.customerMeetingsEnabled) throw new ForbiddenException('Doanh nghiệp chưa cho khách tự tạo cuộc họp. Bạn hãy nhắn tin để nhân viên mời họp.');
    const access = await this.chat.access(c.tenantId, customerViewer(c), body?.conversationId);
    const conversation = access.conversation;
    if (conversation.dissolved_at) throw new ConflictException('Nhóm đã giải tán.');
    await this.throttle(c.tenantId, c.accountId);
    const members = (await store.activeParticipants(db, conversation.id)).filter((m) => m.participant_type === 'staff').map((m) => m.participant_id.toLowerCase());
    const owner = (conversation.peer_staff_id ?? conversation.assigned_user_id ?? members[0] ?? null)?.toLowerCase() ?? null;
    if (!owner) throw new ConflictException('Chưa có nhân viên phụ trách để họp cùng, bạn hãy nhắn tin trước.');
    const tenant = await this.tenantOf(c.tenantId);
    const input = normalizeMeetingInput(body, { maxScheduleDays: settings.meetingMaxScheduleDays, defaultMinutes: settings.meetingDefaultMinutes, fallbackTitle: `Họp với ${tenant.name}` }, this.now());
    const id = await this.create(c.tenantId, conversation, { type: 'customer', id: c.accountId, name: c.displayName || 'Khách hàng' }, owner, [owner, ...members], input, settings.meetingReminderMinutes);
    return this.customerGet(c, id);
  }

  /** Khách huỷ cuộc họp do CHÍNH mình tạo (chưa kết thúc). */
  async customerCancel(c: CustomerPrincipal, id: string): Promise<ConnectMeetingView> {
    const db = await this.databases.pool(c.tenantId);
    const row = await this.customerRow(db, c, id);
    if (!(row.created_by_type === 'customer' && row.created_by_id === c.accountId)) throw new ForbiddenException('Bạn chỉ huỷ được cuộc họp do mình tạo.');
    await this.cancel(c.tenantId, row, { type: 'customer', id: c.accountId, name: c.displayName || 'Khách hàng' });
    return this.customerGet(c, row.id);
  }

  /* ------------------------------------------------------------- NHÂN VIÊN ------------------------------------------------------------- */

  async staffList(p: StaffPrincipal & { tenantSlug?: string }, conversationId: string): Promise<ConnectMeetingList> {
    const { viewer } = await this.staff.chatFor(p);
    const access = await this.chat.access(p.tenantId, viewer, conversationId);
    const db = await this.databases.pool(p.tenantId);
    if (!(await goiHopTablesReady(db))) return { items: [] };
    const rows = (
      await db.query<MeetingRow>(`${SELECT} WHERE m.conversation_id = $1 AND ${VISIBLE} ORDER BY (m.cancelled_at IS NOT NULL OR m.end_at < now()), m.scheduled_at LIMIT 50`, [access.conversation.id])
    ).rows;
    const side: Side = { kind: 'staff', p, tenantCode: p.tenantSlug ?? '' };
    return { items: await Promise.all(rows.map((row: MeetingRow) => this.view(db, row, side))) };
  }

  async staffGet(p: StaffPrincipal & { tenantSlug?: string }, id: string): Promise<ConnectMeetingView> {
    const { db, row } = await this.staffRow(p, id);
    return this.view(db, row, { kind: 'staff', p, tenantCode: p.tenantSlug ?? '' });
  }

  /** Nhân viên mời khách của hội thoại họp online ("Họp ngay" hoặc lên lịch), kèm đồng nghiệp tuỳ chọn. */
  async staffCreate(p: StaffPrincipal & { tenantSlug?: string }, conversationId: string, body: CreateConnectMeetingBody): Promise<ConnectMeetingView> {
    const { viewer } = await this.staff.chatFor(p);
    const access = await this.chat.access(p.tenantId, viewer, conversationId);
    const conversation = access.conversation;
    if (conversation.dissolved_at) throw new ConflictException('Nhóm đã giải tán.');
    const db = await this.databases.pool(p.tenantId);
    await this.requireReady(db, p.tenantId);
    const settings = await readCallSettings(db);
    const members = (await store.activeParticipants(db, conversation.id)).filter((m) => m.participant_type === 'staff').map((m) => m.participant_id.toLowerCase());
    const extra = Array.isArray(body?.staffUserIds) ? body.staffUserIds.filter((id): id is string => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)).map((id) => id.toLowerCase()).slice(0, 50) : [];
    const active = await this.activeUserIds(db, extra);
    if (active.length !== new Set(extra).size) throw new BadRequestException('Có đồng nghiệp không còn hoạt động hoặc không thuộc công ty.');
    const invited = [...(conversation.peer_staff_id ? [conversation.peer_staff_id] : []), ...(conversation.assigned_user_id ? [conversation.assigned_user_id] : []), ...members, ...active];
    const customerName = conversation.kind === 'group' ? conversation.title : (await db.query<{ display_name: string }>(`SELECT display_name FROM connect_schema.customer_accounts WHERE id = $1`, [conversation.customer_id])).rows[0]?.display_name;
    const input = normalizeMeetingInput(body, { maxScheduleDays: settings.meetingMaxScheduleDays, defaultMinutes: settings.meetingDefaultMinutes, fallbackTitle: `Họp với ${customerName || 'khách hàng'}` }, this.now());
    const id = await this.create(p.tenantId, conversation, { type: 'staff', id: p.userId.toLowerCase(), name: p.displayName || 'Nhân viên' }, p.userId.toLowerCase(), invited, input, settings.meetingReminderMinutes);
    return this.staffGet(p, id);
  }

  async staffCancel(p: StaffPrincipal & { tenantSlug?: string }, id: string): Promise<ConnectMeetingView> {
    const { row } = await this.staffRow(p, id);
    if (!this.staffCanCancel(p, row)) throw new ForbiddenException('Bạn không huỷ được cuộc họp này.');
    await this.cancel(p.tenantId, row, { type: 'staff', id: p.userId, name: p.displayName || 'Nhân viên' });
    return this.staffGet(p, row.id);
  }

  /** Nhân viên bổ sung biên bản / link ghi hình cho phiên họp gần nhất: thẻ "Biên bản họp" cập nhật theo. */
  async staffUpdateSession(p: StaffPrincipal & { tenantSlug?: string }, id: string, body: UpdateConnectMeetingSessionBody): Promise<ConnectMeetingView> {
    const { row } = await this.staffRow(p, id);
    const minutes = body?.minutes === undefined ? undefined : typeof body.minutes === 'string' && body.minutes.trim() ? body.minutes.trim().slice(0, 4000) : null;
    let recordingUrl: string | null | undefined;
    if (body?.recordingUrl !== undefined) {
      recordingUrl = body.recordingUrl === null || body.recordingUrl === '' ? null : httpsUrl(body.recordingUrl);
      if (recordingUrl === null && body.recordingUrl) throw new BadRequestException('Link ghi hình phải là địa chỉ https.');
    }
    if (minutes === undefined && recordingUrl === undefined) throw new BadRequestException('Không có gì để cập nhật.');
    await this.databases.transaction(p.tenantId, async (tx) => {
      const session = (
        await tx.query<{ call_id: string; started_at: Date; ended_at: Date; attendees: ConnectMeetingPerson[]; minutes: string | null; recording_url: string | null; message_id: string | null }>(
          `SELECT call_id, started_at, ended_at, attendees, minutes, recording_url, message_id FROM connect_schema.meeting_sessions WHERE meeting_id = $1 ORDER BY ended_at DESC LIMIT 1 FOR UPDATE`,
          [row.id],
        )
      ).rows[0];
      if (!session) throw new ConflictException('Cuộc họp chưa có phiên nào để ghi biên bản.');
      const nextMinutes = minutes === undefined ? session.minutes : minutes;
      const nextUrl = recordingUrl === undefined ? session.recording_url : recordingUrl;
      await tx.query(`UPDATE connect_schema.meeting_sessions SET minutes = $3, recording_url = $4 WHERE meeting_id = $1 AND call_id = $2`, [row.id, session.call_id, nextMinutes, nextUrl]);
      const started = new Date(session.started_at).toISOString();
      const ended = new Date(session.ended_at).toISOString();
      const value: ConnectMeetingSession = {
        startedAt: started,
        endedAt: ended,
        durationMinutes: Math.max(1, Math.round((Date.parse(ended) - Date.parse(started)) / 60_000)),
        attendees: Array.isArray(session.attendees) ? session.attendees : [],
        minutes: nextMinutes,
        recordingUrl: nextUrl,
      };
      await tx.query(`UPDATE connect_schema.meetings SET last_session = $2::jsonb, updated_at = now() WHERE id = $1`, [row.id, JSON.stringify({ ...value, callId: session.call_id, messageId: session.message_id })]);
      if (session.message_id) {
        const people = await meetingPeople(tx, row);
        const meta = meetingCardMeta('summary', row, { participantCount: people.length, orderCode: await orderCodeOf(tx, row.crm_order_id), session: value });
        await tx.query(`UPDATE connect_schema.messages SET system_event = $2::jsonb, body = $3, updated_at = now() WHERE id = $1`, [session.message_id, JSON.stringify(meetingSystemEvent(meta)), store.sealMessageBody(await store.messageCipher(tx), meetingCardBody(meta), 'system').body]);
        await outbox(tx, p.tenantId, CONNECT_CONVERSATION_CHANGED_EVENT, row.conversation_id, {
          conversationId: row.conversation_id,
          change: 'message',
          actorType: 'staff',
          actorId: p.userId,
          customerRecipientIds: people.filter((x) => x.type === 'customer').map((x) => x.id),
        });
      }
      await store.audit(tx, { actorType: 'staff', actorId: p.userId, action: 'meeting.session.update', targetType: 'meeting', targetId: row.id, detail: { minutes: minutes !== undefined, recordingUrl: recordingUrl !== undefined } });
    });
    return this.staffGet(p, row.id);
  }

  /* ------------------------------------------------------------- NỘI BỘ (realtime-api) ------------------------------------------------------------- */

  /**
   * Khách vào phòng họp được không (realtime-api hỏi mỗi lần khách vào): cuộc họp Connect chưa huỷ, phòng họp (link) còn hiệu lực, khách là thành viên đang hoạt động của
   * hội thoại. Mọi lý do khác: 404 chung.
   */
  async customerAccess(tenantId: string, customerId: string, id: string) {
    const db = await this.databases.pool(tenantId);
    if (!(await goiHopTablesReady(db))) throw new NotFoundException(NOT_FOUND);
    const row = (
      await db.query<{ id: string; room_meeting_id: string; conversation_id: string; title: string; code: string; created_by: string; display_name: string }>(
        `SELECT m.id, m.room_meeting_id, m.conversation_id, cm.title, cm.code, cm.created_by::text AS created_by, ca.display_name
           FROM connect_schema.meetings m
           JOIN chat_schema.meetings cm ON cm.id = m.room_meeting_id AND cm.revoked_at IS NULL
           JOIN connect_schema.conversations c ON c.id = m.conversation_id AND c.dissolved_at IS NULL
           JOIN connect_schema.participants p ON p.conversation_id = m.conversation_id AND p.participant_type = 'customer' AND p.participant_id = $2 AND p.left_at IS NULL
           JOIN connect_schema.customer_accounts ca ON ca.id = p.participant_id AND ca.status = 'active'
          WHERE m.id = $1 AND m.cancelled_at IS NULL`,
        [requireUuid(id, 'Mã cuộc họp'), customerId],
      )
    ).rows[0];
    if (!row) throw new NotFoundException(NOT_FOUND);
    return {
      ok: true as const,
      meeting: { id: row.room_meeting_id, code: row.code, title: row.title, createdBy: row.created_by },
      customerName: row.display_name,
      conversationId: row.conversation_id,
    };
  }

  /* ------------------------------------------------------------- nội bộ lớp ------------------------------------------------------------- */

  private async create(
    tenantId: string,
    conversation: store.ConversationRow,
    creator: { readonly type: 'staff' | 'customer'; readonly id: string; readonly name: string },
    ownerStaffId: string,
    invitedStaff: readonly string[],
    input: ReturnType<typeof normalizeMeetingInput>,
    reminderMinutes: number,
  ): Promise<string> {
    return this.databases.transaction(tenantId, async (tx) => {
      const orderColumn = await store.hasColumn(tx, 'conversations', 'crm_order_id');
      const orderId = orderColumn ? ((await tx.query<{ crm_order_id: string | null }>(`SELECT crm_order_id FROM connect_schema.conversations WHERE id = $1`, [conversation.id])).rows[0]?.crm_order_id ?? null) : null;
      let room: { id: string; code: string } | undefined;
      for (let attempt = 0; attempt < 4 && !room; attempt += 1) {
        const code = generateConnectMeetingCode();
        room = (
          await tx.query<{ id: string; code: string }>(
            `INSERT INTO chat_schema.meetings (code, title, description, scheduled_at, end_at, created_by, allow_guests)
             VALUES ($1, $2, $3, $4, $5, $6, false) ON CONFLICT (code) DO NOTHING RETURNING id, code`,
            [code, input.title, input.description, input.scheduledAt, input.endAt, ownerStaffId],
          )
        ).rows[0];
      }
      if (!room) throw new ServiceUnavailableException('Chưa tạo được phòng họp, vui lòng thử lại.');
      const staffIds = [...new Set(invitedStaff.map((id) => id.toLowerCase()))].filter((id) => id !== ownerStaffId);
      const activeStaff = await this.activeUserIds(tx, staffIds);
      const hasParticipants = (await tx.query<{ ready: boolean }>(`SELECT to_regclass('chat_schema.meeting_participants') IS NOT NULL AS ready`)).rows[0]?.ready === true;
      if (hasParticipants && activeStaff.length > 0) {
        await tx.query(
          `INSERT INTO chat_schema.meeting_participants (meeting_id, user_id, added_by) SELECT $1, unnest($2::uuid[]), $3 ON CONFLICT DO NOTHING`,
          [room.id, activeStaff, ownerStaffId],
        );
      }
      // "Họp ngay" không cần nhắc trước giờ.
      const remindNow = input.immediate || reminderMinutes <= 0 || input.scheduledAt.getTime() - this.now() <= 60_000;
      const meeting = (
        await tx.query<{ id: string; scheduled_at: Date; end_at: Date; crm_order_id: string | null; title: string; created_by_name: string }>(
          `INSERT INTO connect_schema.meetings (room_meeting_id, conversation_id, crm_order_id, title, description, scheduled_at, end_at, created_by_type, created_by_id, created_by_name, reminded_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id, scheduled_at, end_at, crm_order_id, title, created_by_name`,
          [room.id, conversation.id, orderId, input.title, input.description, input.scheduledAt, input.endAt, creator.type, creator.id, creator.name.slice(0, 80), remindNow ? new Date(this.now()) : null],
        )
      ).rows[0]!;
      const people = await meetingPeople(tx, { room_meeting_id: room.id, conversation_id: conversation.id });
      const meta = meetingCardMeta('invited', meeting, { participantCount: people.length, orderCode: await orderCodeOf(tx, orderId) });
      const body = meetingCardBody(meta);
      const { row } = await store.insertMessage(tx, {
        conversationId: conversation.id, senderType: creator.type, senderId: creator.id, senderName: creator.name.slice(0, 80), body, clientMsgId: null, kind: 'system', systemEvent: meetingSystemEvent(meta) as unknown as Record<string, unknown>,
      });
      await store.touchConversationLast(tx, conversation.id, body, row.created_at);
      const customers = people.filter((x) => x.type === 'customer').map((x) => x.id);
      await outbox(tx, tenantId, CONNECT_CONVERSATION_CHANGED_EVENT, conversation.id, { conversationId: conversation.id, change: 'message', actorType: creator.type, actorId: creator.id, customerRecipientIds: customers });
      const notify = customers.filter((id) => !(creator.type === 'customer' && id === creator.id));
      if (notify.length > 0) {
        const notice: ConnectNoticePayload = { conversationId: conversation.id, kind: 'added', actorName: creator.name, groupTitle: conversation.kind === 'group' ? conversation.title : null, text: body.slice(0, 200), customerRecipientIds: notify };
        await outbox(tx, tenantId, CONNECT_NOTICE_EVENT, conversation.id, notice);
      }
      const staffRecipients = [...new Set([ownerStaffId, ...activeStaff])].filter((id) => !(creator.type === 'staff' && id === creator.id));
      if (staffRecipients.length > 0) {
        // Nhân viên được mời nhận thông báo "mời bạn họp trực tuyến" như cuộc họp nội bộ (mở /meet/<mã>), thấy cuộc họp ở "Cuộc họp của tôi".
        const invited: CoreMeetingInvitedPayload = {
          meetingId: room.id,
          code: room.code,
          title: input.title,
          scheduledAt: input.scheduledAt.toISOString(),
          endAt: input.endAt.toISOString(),
          actorUserId: creator.id,
          actorName: creator.type === 'customer' ? `${creator.name} (khách hàng)` : creator.name,
          recipientUserIds: staffRecipients,
          summary: `${creator.type === 'customer' ? `${creator.name} (khách hàng)` : creator.name} mời bạn họp trực tuyến: ${input.title}`,
          deepLink: `/meet/${room.code}`,
        };
        await outbox(tx, tenantId, CORE_MEETING_INVITED_EVENT, conversation.id, invited);
      }
      await store.audit(tx, { actorType: creator.type, actorId: creator.id, action: 'meeting.create', targetType: 'meeting', targetId: meeting.id, detail: { conversationId: conversation.id, immediate: input.immediate } });
      return meeting.id;
    });
  }

  private async cancel(tenantId: string, row: MeetingRow, actor: { type: 'staff' | 'customer'; id: string; name: string }): Promise<void> {
    if (row.cancelled_at) return;
    if (meetingStatus(row, this.now()) === 'ended') throw new ConflictException('Cuộc họp đã kết thúc.');
    await this.databases.transaction(tenantId, async (tx) => {
      const updated = await tx.query(`UPDATE connect_schema.meetings SET cancelled_at = now(), cancelled_by = $2, updated_at = now() WHERE id = $1 AND cancelled_at IS NULL`, [row.id, actor.id]);
      if (!updated.rowCount) return;
      // Thu hồi link họp: không ai vào phòng được nữa (người đang trong phòng ở lại tới khi rời).
      await tx.query(`UPDATE chat_schema.meetings SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, [row.room_meeting_id]);
      const people = await meetingPeople(tx, row);
      const meta = meetingCardMeta('cancelled', row, { participantCount: people.length, orderCode: await orderCodeOf(tx, row.crm_order_id) });
      const body = meetingCardBody(meta);
      const { row: message } = await store.insertMessage(tx, {
        conversationId: row.conversation_id, senderType: actor.type, senderId: actor.id, senderName: actor.name.slice(0, 80), body, clientMsgId: null, kind: 'system', systemEvent: meetingSystemEvent(meta) as unknown as Record<string, unknown>,
      });
      await store.touchConversationLast(tx, row.conversation_id, body, message.created_at);
      const customers = people.filter((x) => x.type === 'customer').map((x) => x.id);
      await outbox(tx, tenantId, CONNECT_CONVERSATION_CHANGED_EVENT, row.conversation_id, { conversationId: row.conversation_id, change: 'message', actorType: actor.type, actorId: actor.id, customerRecipientIds: customers });
      const notify = customers.filter((id) => !(actor.type === 'customer' && id === actor.id));
      if (notify.length > 0) {
        const notice: ConnectNoticePayload = { conversationId: row.conversation_id, kind: 'added', actorName: actor.name, groupTitle: row.kind === 'group' ? row.conversation_title : null, text: body.slice(0, 200), customerRecipientIds: notify };
        await outbox(tx, tenantId, CONNECT_NOTICE_EVENT, row.conversation_id, notice);
      }
      await store.audit(tx, { actorType: actor.type, actorId: actor.id, action: 'meeting.cancel', targetType: 'meeting', targetId: row.id });
    });
  }

  private async view(db: store.Db, row: MeetingRow, side: Side): Promise<ConnectMeetingView> {
    const now = this.now();
    const people = await meetingPeople(db, row);
    const status = meetingStatus(row, now);
    const joinPath = side.kind === 'customer' ? `/${side.tenantCode}/hop/${row.id}` : `/meet/${row.code}`;
    const copyLink = side.kind === 'customer' ? `${this.portalOrigin ?? ''}${joinPath}` : `${this.meetingBaseUrl}${joinPath}`;
    const session = row.last_session;
    const canCancel =
      (status === 'scheduled' || status === 'live') &&
      (side.kind === 'customer' ? row.created_by_type === 'customer' && row.created_by_id === side.c.accountId : this.staffCanCancel(side.p, row));
    return {
      id: row.id,
      conversationId: row.conversation_id,
      conversationTitle: row.conversation_title,
      title: row.title,
      description: row.description,
      scheduledAt: new Date(row.scheduled_at).toISOString(),
      endAt: new Date(row.end_at).toISOString(),
      status,
      live: status === 'live',
      createdBy: { type: row.created_by_type, id: row.created_by_id, name: row.created_by_name },
      participants: people,
      participantCount: people.length,
      order: row.crm_order_id ? { id: row.crm_order_id, code: await orderCodeOf(db, row.crm_order_id) } : null,
      joinPath,
      copyLink,
      canCancel,
      lastSession: session
        ? { startedAt: session.startedAt, endedAt: session.endedAt, durationMinutes: session.durationMinutes, attendees: session.attendees ?? [], minutes: session.minutes ?? null, recordingUrl: session.recordingUrl ?? null }
        : null,
    };
  }

  private staffCanCancel(p: StaffPrincipal, row: MeetingRow): boolean {
    if (row.created_by_type === 'staff' && row.created_by_id.toLowerCase() === p.userId.toLowerCase()) return true;
    if (row.assigned_user_id && row.assigned_user_id.toLowerCase() === p.userId.toLowerCase()) return true;
    return staffCan(p, CONNECT_PERMISSIONS.inboxManage);
  }

  private async customerRow(db: store.Db, c: CustomerPrincipal, id: string): Promise<MeetingRow> {
    if (!(await goiHopTablesReady(db))) throw new NotFoundException(NOT_FOUND);
    const row = (
      await db.query<MeetingRow>(
        `${SELECT} WHERE m.id = $1 AND EXISTS (SELECT 1 FROM connect_schema.participants p WHERE p.conversation_id = m.conversation_id AND p.participant_type = 'customer' AND p.participant_id = $2 AND p.left_at IS NULL)`,
        [requireUuid(id, 'Mã cuộc họp'), c.accountId],
      )
    ).rows[0];
    if (!row) throw new NotFoundException(NOT_FOUND);
    return row;
  }

  private async staffRow(p: StaffPrincipal, id: string): Promise<{ db: store.Db; row: MeetingRow }> {
    const { viewer } = await this.staff.chatFor(p);
    const db = await this.databases.pool(p.tenantId);
    if (!(await goiHopTablesReady(db))) throw new NotFoundException(NOT_FOUND);
    const row = (await db.query<MeetingRow>(`${SELECT} WHERE m.id = $1`, [requireUuid(id, 'Mã cuộc họp')])).rows[0];
    if (!row) throw new NotFoundException(NOT_FOUND);
    // Ngoài phạm vi hội thoại: cùng câu 404.
    await this.chat.access(p.tenantId, viewer, row.conversation_id, db).catch(() => {
      throw new NotFoundException(NOT_FOUND);
    });
    return { db, row };
  }

  private async customerSide(c: CustomerPrincipal): Promise<Side> {
    return { kind: 'customer', c, tenantCode: (await this.tenantOf(c.tenantId)).slug };
  }

  private async tenantOf(tenantId: string): Promise<{ slug: string; name: string }> {
    const tenant = await this.tenants.tenantById(tenantId).catch(() => null);
    return { slug: tenant?.slug ?? '', name: tenant?.name ?? 'doanh nghiệp' };
  }

  private async activeUserIds(db: store.Db, ids: readonly string[]): Promise<string[]> {
    const unique = [...new Set(ids.map((id) => id.toLowerCase()))];
    if (unique.length === 0) return [];
    return (await db.query<{ id: string }>(`SELECT id::text AS id FROM core_schema.users WHERE id = ANY($1::uuid[]) AND status = 'active' AND is_active = true`, [unique])).rows.map((r: { id: string }) => r.id.toLowerCase());
  }

  private async featureOn(tenantId: string): Promise<boolean> {
    try {
      await this.limits.assertFeature(tenantId, 'feature.meeting_link');
      return true;
    } catch {
      return false;
    }
  }

  private async requireReady(db: store.Db, tenantId: string): Promise<void> {
    if (!(await goiHopTablesReady(db))) throw new ServiceUnavailableException('Họp online với khách chưa sẵn sàng (chưa cập nhật dữ liệu). Vui lòng thử lại sau.');
    if (!(await this.featureOn(tenantId))) throw new ForbiddenException('Gói của công ty chưa có họp trực tuyến bằng link.');
  }

  private async throttle(tenantId: string, accountId: string): Promise<void> {
    if (!this.rates) return;
    const { count, ttlSeconds } = await this.rates.hit(`connect:act:meeting:${tenantId}:${accountId}`, 3600);
    if (count > CUSTOMER_MEETINGS_PER_HOUR) {
      throw new HttpException({ statusCode: HttpStatus.TOO_MANY_REQUESTS, message: `Bạn tạo cuộc họp quá nhanh. Vui lòng thử lại sau ${Math.max(1, Math.ceil(ttlSeconds / 60))} phút.` }, HttpStatus.TOO_MANY_REQUESTS);
    }
  }
}
