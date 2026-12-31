import { DEFAULT_CHAT_GROUP_SETTINGS } from '@enterprise-platform/contracts-chat';
import {
  CONNECT_GROUP_EVENT_SYSTEM_EVENT,
  CONNECT_GROUP_EVENT_TYPE_LABELS,
  eventReminderLabel,
  type ConnectGroupEventType,
  type ConnectGroupEventView,
  type ConnectInviteGroupSettings,
  type ConnectRsvp,
  type SaveGroupEventBody,
} from '@enterprise-platform/contracts-connect';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { ConnectChat, Viewer } from './connect-chat.service.js';
import type { ConnectDatabases } from './connect-deps.js';
import { writeChanged, writeNotice } from './connect-events.js';
import { EventInputError, eventCardText, nextOccurrence, normalizeEventInput, type NormalizedEventInput } from './connect-group-events-logic.js';
import { inviterNames, schemaReady, writeStaffNotice } from './connect-invite-trace.js';
import { requireUuid } from './connect-messaging.js';
import * as store from './connect-store.js';

const iso = (value: unknown): string | null => (value ? new Date(value as string).toISOString() : null);

/** Dòng sự kiện đọc từ CSDL (ngày đọc bằng `to_char` để không lệch múi giờ của node-postgres). */
export interface GroupEventRow {
  readonly id: string;
  readonly conversation_id: string;
  readonly type: ConnectGroupEventType;
  readonly title: string;
  readonly event_date: string;
  readonly time_label: string | null;
  readonly starts_at: Date;
  readonly next_at: Date | null;
  readonly place: string | null;
  readonly repeat_yearly: boolean;
  readonly rsvp_enabled: boolean;
  readonly reminder_minutes: number[];
  readonly contribution_enabled: boolean;
  readonly contribution_note: string | null;
  readonly message_id: string | null;
  readonly created_by_type: 'staff' | 'customer';
  readonly created_by: string;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly cancelled_at: Date | null;
}

/**
 * Kho sự kiện nhóm, tham số hoá theo SCHEMA để nhóm cá nhân (phần W7) dùng lại cùng hình dạng bảng ở kho khác (vd. DB nền tảng).
 * Không kiểm quyền: bên gọi kiểm trước (thành viên nhóm, trưởng/phó...).
 */
export class GroupEventStore {
  constructor(readonly schema = 'connect_schema') {
    if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error('Schema không hợp lệ.');
  }

  private get t() {
    const s = this.schema;
    return { events: `${s}.group_events`, rsvps: `${s}.group_event_rsvps`, contributions: `${s}.group_event_contributions`, sent: `${s}.group_event_reminders_sent` };
  }

  readonly columns = `e.id, e.conversation_id, e.type, e.title, to_char(e.event_date, 'YYYY-MM-DD') AS event_date, e.time_label, e.starts_at, e.next_at, e.place, e.repeat_yearly, e.rsvp_enabled,
    e.reminder_minutes, e.contribution_enabled, e.contribution_note, e.message_id, e.created_by_type, e.created_by, e.created_at, e.updated_at, e.cancelled_at`;

  async list(db: store.Db, conversationId: string, options: { readonly upcoming?: boolean; readonly limit?: number } = {}): Promise<GroupEventRow[]> {
    return (await db.query<GroupEventRow>(
      `SELECT ${this.columns} FROM ${this.t.events} e WHERE e.conversation_id = $1 AND e.cancelled_at IS NULL ${options.upcoming ? 'AND e.next_at IS NOT NULL' : ''}
        ORDER BY coalesce(e.next_at, e.starts_at) ${options.upcoming ? 'ASC' : 'DESC'} LIMIT $2`,
      [conversationId, Math.min(Math.max(options.limit ?? 100, 1), 200)],
    )).rows;
  }

  async byId(db: store.Db, conversationId: string, id: string, forUpdate = false): Promise<GroupEventRow | null> {
    return (await db.query<GroupEventRow>(`SELECT ${this.columns} FROM ${this.t.events} e WHERE e.id = $1 AND e.conversation_id = $2${forUpdate ? ' FOR UPDATE' : ''}`, [id, conversationId])).rows[0] ?? null;
  }

  async insert(db: store.Db, conversationId: string, input: NormalizedEventInput, by: { type: 'staff' | 'customer'; id: string }, now: Date): Promise<string> {
    return (await db.query<{ id: string }>(
      `INSERT INTO ${this.t.events} (conversation_id, type, title, event_date, time_label, starts_at, next_at, place, repeat_yearly, rsvp_enabled, reminder_minutes, contribution_enabled, contribution_note, created_by_type, created_by)
       VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10, $11::int[], $12, $13, $14, $15) RETURNING id`,
      [conversationId, input.type, input.title, input.date, input.timeLabel, input.startsAt, nextOccurrence(input.startsAt, input.repeatYearly, now), input.place, input.repeatYearly, input.rsvpEnabled, input.reminderMinutes, input.contributionEnabled, input.contributionNote, by.type, by.id],
    )).rows[0].id;
  }

  async update(db: store.Db, id: string, input: NormalizedEventInput, now: Date): Promise<void> {
    await db.query(
      `UPDATE ${this.t.events} SET type = $2, title = $3, event_date = $4::date, time_label = $5, starts_at = $6, next_at = $7, place = $8, repeat_yearly = $9, rsvp_enabled = $10,
              reminder_minutes = $11::int[], contribution_enabled = $12, contribution_note = $13, updated_at = now() WHERE id = $1`,
      [id, input.type, input.title, input.date, input.timeLabel, input.startsAt, nextOccurrence(input.startsAt, input.repeatYearly, now), input.place, input.repeatYearly, input.rsvpEnabled, input.reminderMinutes, input.contributionEnabled, input.contributionNote],
    );
  }

  async setMessage(db: store.Db, id: string, messageId: string): Promise<void> {
    await db.query(`UPDATE ${this.t.events} SET message_id = $2 WHERE id = $1`, [id, messageId]);
  }

  async cancel(db: store.Db, id: string): Promise<boolean> {
    return ((await db.query(`UPDATE ${this.t.events} SET cancelled_at = now(), next_at = NULL, updated_at = now() WHERE id = $1 AND cancelled_at IS NULL`, [id])).rowCount ?? 0) > 0;
  }

  async setRsvp(db: store.Db, id: string, who: { type: 'staff' | 'customer'; id: string }, response: ConnectRsvp | null): Promise<void> {
    if (response === null) await db.query(`DELETE FROM ${this.t.rsvps} WHERE event_id = $1 AND participant_type = $2 AND participant_id = $3`, [id, who.type, who.id]);
    else await db.query(`INSERT INTO ${this.t.rsvps} (event_id, participant_type, participant_id, response) VALUES ($1, $2, $3, $4) ON CONFLICT (event_id, participant_type, participant_id) DO UPDATE SET response = EXCLUDED.response, updated_at = now()`, [id, who.type, who.id, response]);
  }

  async setContribution(db: store.Db, id: string, who: { type: 'staff' | 'customer'; id: string }, contributed: boolean): Promise<void> {
    if (contributed) await db.query(`INSERT INTO ${this.t.contributions} (event_id, participant_type, participant_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [id, who.type, who.id]);
    else await db.query(`DELETE FROM ${this.t.contributions} WHERE event_id = $1 AND participant_type = $2 AND participant_id = $3`, [id, who.type, who.id]);
  }

  /** RSVP và đã góp của nhiều sự kiện, chỉ của người còn trong nhóm (`members` = khoá loại:id). */
  async tallies(db: store.Db, ids: readonly string[]): Promise<{ rsvps: Array<{ event_id: string; participant_type: string; participant_id: string; response: ConnectRsvp }>; contributions: Array<{ event_id: string; participant_type: string; participant_id: string }> }> {
    if (ids.length === 0) return { rsvps: [], contributions: [] };
    const [rsvps, contributions] = await Promise.all([
      db.query<{ event_id: string; participant_type: string; participant_id: string; response: ConnectRsvp }>(`SELECT event_id, participant_type, participant_id, response FROM ${this.t.rsvps} WHERE event_id = ANY($1::uuid[])`, [ids]),
      db.query<{ event_id: string; participant_type: string; participant_id: string }>(`SELECT event_id, participant_type, participant_id FROM ${this.t.contributions} WHERE event_id = ANY($1::uuid[])`, [ids]),
    ]);
    return { rsvps: rsvps.rows, contributions: contributions.rows };
  }
}

/** Dựng DTO của nhiều sự kiện cho một người xem (đếm RSVP/đã góp chỉ trong thành viên còn ở nhóm). Thuần, dùng chung cho W7. */
export function eventViews(
  rows: readonly GroupEventRow[],
  input: {
    readonly viewer: { readonly type: 'staff' | 'customer'; readonly id: string };
    readonly memberKeys: ReadonlySet<string>;
    readonly tallies: Awaited<ReturnType<GroupEventStore['tallies']>>;
    readonly creatorName: (type: 'staff' | 'customer', id: string) => string;
    readonly canManage: boolean;
  },
): ConnectGroupEventView[] {
  const key = (type: string, id: string) => `${type}:${id.toLowerCase()}`;
  const mineKey = key(input.viewer.type, input.viewer.id);
  return rows.map((row) => {
    const rsvps = input.tallies.rsvps.filter((r) => r.event_id === row.id && input.memberKeys.has(key(r.participant_type, r.participant_id)));
    const gifts = input.tallies.contributions.filter((c) => c.event_id === row.id && input.memberKeys.has(key(c.participant_type, c.participant_id)));
    const mine = rsvps.find((r) => key(r.participant_type, r.participant_id) === mineKey)?.response ?? null;
    return {
      id: row.id, conversationId: row.conversation_id, type: row.type, icon: CONNECT_GROUP_EVENT_TYPE_LABELS[row.type]?.icon ?? 'calendar', title: row.title, date: row.event_date, timeLabel: row.time_label,
      startsAt: iso(row.starts_at) as string, nextAt: iso(row.next_at), place: row.place, repeatYearly: row.repeat_yearly, rsvpEnabled: row.rsvp_enabled,
      reminderMinutes: row.reminder_minutes ?? [], reminderLabel: eventReminderLabel(row.reminder_minutes ?? []), contributionEnabled: row.contribution_enabled, contributionNote: row.contribution_note,
      rsvp: { yes: rsvps.filter((r) => r.response === 'yes').length, maybe: rsvps.filter((r) => r.response === 'maybe').length, no: rsvps.filter((r) => r.response === 'no').length, mine },
      contribution: { count: gifts.length, total: input.memberKeys.size, mine: gifts.some((c) => key(c.participant_type, c.participant_id) === mineKey) },
      createdBy: { kind: row.created_by_type, id: row.created_by, name: input.creatorName(row.created_by_type, row.created_by) },
      createdAt: iso(row.created_at) as string, cancelledAt: iso(row.cancelled_at),
      canEdit: !row.cancelled_at && (input.canManage || key(row.created_by_type, row.created_by) === mineKey),
    };
  });
}

/**
 * Sự kiện trong nhóm (màn 22–23): tạo/sửa/huỷ, RSVP (Tham gia / Có thể / Không), đánh dấu đã góp quà (KHÔNG xử lý tiền), lịch nhóm. Dùng chung khách và nhân viên.
 * Tạo sự kiện: thành viên nhóm khi nhóm cho phép ghim/ghi chú/bình chọn của thành viên (`membersPin`, như bình chọn), luôn được với trưởng/phó và nhân viên quản lý nhóm.
 * Nhắc giờ do worker quét (`sweepConnectGroupEventReminders`).
 */
export class ConnectGroupEvents {
  readonly store = new GroupEventStore();

  constructor(
    private readonly databases: ConnectDatabases,
    private readonly chat: ConnectChat,
    private readonly settings: (tenantId: string) => Promise<ConnectInviteGroupSettings>,
    private readonly limit: (action: 'event' | 'rsvp', tenantId: string, viewer: Viewer) => Promise<void> = async () => undefined,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async group(tenantId: string, viewer: Viewer, id: unknown) {
    const access = await this.chat.access(tenantId, viewer, id);
    if (access.conversation.kind !== 'group') throw new ConflictException('Sự kiện chỉ có trong nhóm.');
    const db = await this.databases.pool(tenantId);
    if (!(await schemaReady(db, 'group_events'))) throw new ConflictException('Máy chủ chưa cập nhật CSDL cho sự kiện nhóm (migration 0075). Vui lòng thử lại sau.');
    const settings = { ...DEFAULT_CHAT_GROUP_SETTINGS, ...(access.conversation.group_settings as object) };
    return { access, db, canCreate: access.admin || (access.member && settings.membersPin !== false) };
  }

  private async views(db: store.Db, viewer: Viewer, conversationId: string, rows: readonly GroupEventRow[], canManage: boolean): Promise<ConnectGroupEventView[]> {
    const members = await store.activeParticipants(db, conversationId);
    const names = await inviterNames(db, rows.map((r) => ({ kind: r.created_by_type, id: r.created_by })));
    return eventViews(rows, {
      viewer, canManage, tallies: await this.store.tallies(db, rows.map((r) => r.id)), creatorName: (type, cid) => names(type, cid),
      memberKeys: new Set(members.map((m) => `${m.participant_type}:${m.participant_id.toLowerCase()}`)),
    });
  }

  private input(body: SaveGroupEventBody, current?: GroupEventRow): NormalizedEventInput {
    try {
      return normalizeEventInput(body, current
        ? { type: current.type, title: current.title, date: current.event_date, timeLabel: current.time_label, place: current.place, repeatYearly: current.repeat_yearly, rsvpEnabled: current.rsvp_enabled, reminderMinutes: current.reminder_minutes ?? [], contributionEnabled: current.contribution_enabled, contributionNote: current.contribution_note }
        : undefined, this.now());
    } catch (error) {
      if (error instanceof EventInputError) throw new BadRequestException(error.message);
      throw error;
    }
  }

  /** 📅 Lịch nhóm: `upcoming` = chỉ sự kiện còn sắp tới (gần nhất trước); không thì mọi sự kiện chưa huỷ (mới nhất trước). */
  async list(tenantId: string, viewer: Viewer, conversationId: unknown, options: { readonly upcoming?: boolean } = {}): Promise<ConnectGroupEventView[]> {
    const { access, db } = await this.group(tenantId, viewer, conversationId);
    return this.views(db, viewer, access.conversation.id, await this.store.list(db, access.conversation.id, { upcoming: options.upcoming }), access.admin);
  }

  async get(tenantId: string, viewer: Viewer, conversationId: unknown, eventId: unknown): Promise<ConnectGroupEventView> {
    const { access, db } = await this.group(tenantId, viewer, conversationId);
    const row = await this.store.byId(db, access.conversation.id, requireUuid(eventId, 'Mã sự kiện'));
    if (!row) throw new NotFoundException('Không tìm thấy sự kiện.');
    return (await this.views(db, viewer, access.conversation.id, [row], access.admin))[0];
  }

  /** Tạo sự kiện: lưu, đăng thẻ vào chat (tin hệ thống `group.event`), báo thành viên (khách: thông báo đẩy; nhân viên: chuông). */
  async create(tenantId: string, viewer: Viewer, conversationId: unknown, body: SaveGroupEventBody): Promise<ConnectGroupEventView> {
    const { access, canCreate } = await this.group(tenantId, viewer, conversationId);
    this.chat.assertActive(access);
    if (!(await this.settings(tenantId)).groupEvents) throw new ForbiddenException('Doanh nghiệp chưa bật sự kiện nhóm.');
    if (!canCreate) throw new ForbiddenException('Nhóm đang tắt quyền tạo của thành viên (ghi chú, bình chọn, sự kiện).');
    const input = this.input(body);
    await this.limit('event', tenantId, viewer);
    const id = await this.databases.transaction(tenantId, async (tx) => {
      const eventId = await this.store.insert(tx, access.conversation.id, input, { type: viewer.type, id: viewer.id }, this.now());
      const text = eventCardText(input);
      const { row } = await store.insertMessage(tx, {
        conversationId: access.conversation.id, senderType: viewer.type, senderId: viewer.id, senderName: viewer.name, body: text, clientMsgId: null, kind: 'system',
        systemEvent: { type: CONNECT_GROUP_EVENT_SYSTEM_EVENT, eventId },
      });
      await this.store.setMessage(tx, eventId, row.id);
      await store.touchConversationLast(tx, access.conversation.id, text, row.created_at);
      await store.audit(tx, { actorType: viewer.type, actorId: viewer.id, action: 'group.event-create', targetType: 'conversation', targetId: access.conversation.id, detail: { eventId, type: input.type } });
      const members = await store.activeParticipants(tx, access.conversation.id);
      const customers = members.filter((m) => m.participant_type === 'customer').map((m) => m.participant_id);
      await writeChanged(tx, tenantId, { conversationId: access.conversation.id, change: 'message', actorType: viewer.type, actorId: viewer.id, customerRecipientIds: customers });
      const notify = customers.filter((c) => !(viewer.type === 'customer' && c === viewer.id));
      const message = `${viewer.name} tạo sự kiện: ${text}`.slice(0, 200);
      if (notify.length > 0) await writeNotice(tx, tenantId, { conversationId: access.conversation.id, kind: 'event', actorName: viewer.name, groupTitle: access.conversation.title, text: message, customerRecipientIds: notify });
      const staff = members.filter((m) => m.participant_type === 'staff' && !(viewer.type === 'staff' && m.participant_id === viewer.id)).map((m) => m.participant_id);
      await writeStaffNotice(tx, tenantId, {
        conversationId: access.conversation.id, kind: 'event_created', title: `Sự kiện mới · ${access.conversation.title ?? 'Nhóm khách'}`, body: message, actorName: viewer.name,
        actorUserId: viewer.type === 'staff' ? viewer.id : null, recipientUserIds: staff, recipientPermissions: [], deepLink: `/connect/${access.conversation.id}`, sourceKey: `event:${eventId}`,
      });
      return eventId;
    });
    return this.get(tenantId, viewer, access.conversation.id, id);
  }

  /** Sửa: người tạo hoặc trưởng/phó nhóm. Đổi giờ thì các mốc nhắc tính lại theo giờ mới (nhắc đã gửi của giờ cũ không gửi lại). */
  async update(tenantId: string, viewer: Viewer, conversationId: unknown, eventId: unknown, body: SaveGroupEventBody): Promise<ConnectGroupEventView> {
    const { access } = await this.group(tenantId, viewer, conversationId);
    this.chat.assertActive(access);
    const id = requireUuid(eventId, 'Mã sự kiện');
    await this.limit('event', tenantId, viewer);
    await this.databases.transaction(tenantId, async (tx) => {
      const current = await this.store.byId(tx, access.conversation.id, id, true);
      if (!current || current.cancelled_at) throw new NotFoundException('Không tìm thấy sự kiện.');
      if (!access.admin && !(current.created_by_type === viewer.type && current.created_by === viewer.id)) throw new ForbiddenException('Chỉ người tạo hoặc trưởng/phó nhóm được sửa sự kiện.');
      const input = this.input(body, current);
      await this.store.update(tx, id, input, this.now());
      if (current.message_id) await tx.query(`UPDATE connect_schema.messages SET body = $3, updated_at = now() WHERE id = $1 AND conversation_id = $2`, [current.message_id, access.conversation.id, store.sealMessageBody(await store.messageCipher(tx), eventCardText(input), 'system').body]);
      await store.audit(tx, { actorType: viewer.type, actorId: viewer.id, action: 'group.event-update', targetType: 'conversation', targetId: access.conversation.id, detail: { eventId: id } });
      await this.signal(tx, tenantId, access.conversation.id, viewer);
    });
    return this.get(tenantId, viewer, access.conversation.id, id);
  }

  async cancel(tenantId: string, viewer: Viewer, conversationId: unknown, eventId: unknown): Promise<void> {
    const { access } = await this.group(tenantId, viewer, conversationId);
    const id = requireUuid(eventId, 'Mã sự kiện');
    await this.databases.transaction(tenantId, async (tx) => {
      const current = await this.store.byId(tx, access.conversation.id, id, true);
      if (!current) throw new NotFoundException('Không tìm thấy sự kiện.');
      if (!access.admin && !(current.created_by_type === viewer.type && current.created_by === viewer.id)) throw new ForbiddenException('Chỉ người tạo hoặc trưởng/phó nhóm được huỷ sự kiện.');
      if (!(await this.store.cancel(tx, id))) return;
      await store.audit(tx, { actorType: viewer.type, actorId: viewer.id, action: 'group.event-cancel', targetType: 'conversation', targetId: access.conversation.id, detail: { eventId: id } });
      await this.signal(tx, tenantId, access.conversation.id, viewer);
    });
  }

  /** RSVP của chính mình (null = bỏ chọn). Sự kiện tắt RSVP hoặc đã huỷ: 409. */
  async rsvp(tenantId: string, viewer: Viewer, conversationId: unknown, eventId: unknown, response: unknown): Promise<ConnectGroupEventView> {
    const { access } = await this.group(tenantId, viewer, conversationId);
    if (!access.member) throw new ForbiddenException('Chỉ thành viên nhóm trả lời được.');
    if (response !== null && response !== 'yes' && response !== 'maybe' && response !== 'no') throw new BadRequestException('Trả lời không hợp lệ.');
    const id = requireUuid(eventId, 'Mã sự kiện');
    await this.limit('rsvp', tenantId, viewer);
    await this.databases.transaction(tenantId, async (tx) => {
      const current = await this.store.byId(tx, access.conversation.id, id);
      if (!current || current.cancelled_at) throw new NotFoundException('Không tìm thấy sự kiện.');
      if (!current.rsvp_enabled) throw new ConflictException('Sự kiện này không nhận trả lời tham gia.');
      await this.store.setRsvp(tx, id, { type: viewer.type, id: viewer.id }, response as ConnectRsvp | null);
      await this.signal(tx, tenantId, access.conversation.id, viewer);
    });
    return this.get(tenantId, viewer, access.conversation.id, id);
  }

  /** "Gom quà": chính mình đánh dấu đã góp / bỏ đánh dấu. Không ghi số tiền, không chuyển tiền. */
  async contribute(tenantId: string, viewer: Viewer, conversationId: unknown, eventId: unknown, contributed: unknown): Promise<ConnectGroupEventView> {
    const { access } = await this.group(tenantId, viewer, conversationId);
    if (!access.member) throw new ForbiddenException('Chỉ thành viên nhóm đánh dấu được.');
    if (typeof contributed !== 'boolean') throw new BadRequestException('Giá trị không hợp lệ.');
    const id = requireUuid(eventId, 'Mã sự kiện');
    await this.limit('rsvp', tenantId, viewer);
    await this.databases.transaction(tenantId, async (tx) => {
      const current = await this.store.byId(tx, access.conversation.id, id);
      if (!current || current.cancelled_at) throw new NotFoundException('Không tìm thấy sự kiện.');
      if (!current.contribution_enabled) throw new ConflictException('Sự kiện này không gom quỹ.');
      await this.store.setContribution(tx, id, { type: viewer.type, id: viewer.id }, contributed);
      await this.signal(tx, tenantId, access.conversation.id, viewer);
    });
    return this.get(tenantId, viewer, access.conversation.id, id);
  }

  /** Báo mọi thành viên làm mới (thẻ sự kiện, lịch nhóm). */
  private async signal(db: store.Db, tenantId: string, conversationId: string, viewer: Viewer): Promise<void> {
    const customers = (await store.activeParticipants(db, conversationId)).filter((m) => m.participant_type === 'customer').map((m) => m.participant_id);
    await writeChanged(db, tenantId, { conversationId, change: 'conversation', actorType: viewer.type, actorId: viewer.id, customerRecipientIds: customers });
  }
}
