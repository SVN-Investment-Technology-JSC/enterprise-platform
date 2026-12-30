import { randomUUID } from 'node:crypto';
import {
  CHAT_REMINDER_MAX_OPEN_PER_CONVERSATION,
  CHAT_REMINDER_TITLE_MAX,
  isChatReminderAudience,
  isChatReminderRepeat,
  nextChatReminderOccurrence,
  type ChatReminder,
  type ChatReminderAudience,
  type ChatReminderList,
  type ChatReminderRepeat,
} from '@enterprise-platform/contracts-chat';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { ConnectDatabases } from './connect-deps.js';
import { requireUuid } from './connect-messaging.js';
import * as store from './connect-store.js';
import type { Access, Viewer } from './connect-chat.service.js';

/**
 * Nhắc hẹn trong chat với khách (mirror chat nội bộ `platform-chat/chat-reminder.service.ts`, cùng DTO `ChatReminder`), bảng
 * `connect_schema.reminders` (migration core 0087).
 *
 * Luật (chốt 29/12): ai vào được hội thoại cũng tạo được "Nhắc tôi" (`SELF`); chỉ NHÂN VIÊN chọn được "Cả cuộc" (`ALL`: mọi thành viên, kể cả khách,
 * khách nhận qua thông báo Connect). Nhắc "Nhắc tôi" của người khác không bao giờ lộ. Người tạo (cùng loại + mã) sửa/xoá; nhân viên quản lý nhóm
 * (trưởng/phó hoặc `connect.group.manage`) sửa/xoá được nhắc "Cả cuộc" của nhóm. Nhóm đã giải tán: chỉ xem và xoá. Việc đến giờ do worker quét
 * (`sweepConnectReminders`), không nằm ở đây.
 */

/** Phần `ConnectChat` mà nhắc hẹn cần (tránh vòng phụ thuộc kiểu). */
export interface ReminderChatPort {
  access(tenantId: string, viewer: Viewer, conversationId: unknown, db?: store.Db): Promise<Access>;
  assertActive(access: Pick<Access, 'conversation'>): void;
  readonly privacy: { expired(tenantId: string, db: store.Db, messageId: string): Promise<boolean> };
}

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** Nội dung nhắc hẹn: gọn khoảng trắng, không rỗng, không ký tự điều khiển, tối đa 200 ký tự (như chat nội bộ). */
export function cleanReminderTitle(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequestException('Nhập nội dung nhắc hẹn.');
  const title = value.replace(/\s+/g, ' ').trim();
  if (!title) throw new BadRequestException('Nhập nội dung nhắc hẹn.');
  if (CONTROL_CHARS.test(title)) throw new BadRequestException('Nội dung nhắc hẹn không hợp lệ.');
  if (title.length > CHAT_REMINDER_TITLE_MAX) throw new BadRequestException(`Nội dung nhắc hẹn tối đa ${CHAT_REMINDER_TITLE_MAX} ký tự.`);
  return title;
}

/** Không cho hẹn xa hơn chừng này (nhập nhầm năm). */
const MAX_AHEAD_MS = 5 * 365 * 24 * 60 * 60 * 1000;

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException('Nhắc hẹn chưa sẵn sàng cho doanh nghiệp này, vui lòng thử lại sau khi hệ thống được cập nhật.');
}

/** Bảng nhắc hẹn (migration core 0087) chưa có: lỗi `undefined_table` của Postgres. */
export function isMissingReminderTable(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === '42P01';
}

function parseTime(value: unknown): Date {
  const date = typeof value === 'string' ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) throw new BadRequestException('Giờ hẹn không hợp lệ.');
  date.setUTCSeconds(0, 0);
  return date;
}

function parseRepeat(value: unknown): ChatReminderRepeat {
  if (!isChatReminderRepeat(value)) throw new BadRequestException('Kiểu lặp lại không hợp lệ.');
  return value;
}

function parseAudience(value: unknown, viewer: Viewer): ChatReminderAudience {
  if (!isChatReminderAudience(value)) throw new BadRequestException('Đối tượng nhận thông báo không hợp lệ.');
  if (value === 'ALL' && viewer.type !== 'staff') throw new BadRequestException('Khách chỉ tạo được nhắc cho chính mình.');
  return value;
}

export interface ConnectReminderRow {
  readonly id: string;
  readonly conversationId: string;
  readonly messageId: string | null;
  readonly title: string;
  readonly remindAt: Date;
  readonly anchorAt: Date;
  readonly repeat: ChatReminderRepeat;
  readonly audience: ChatReminderAudience;
  readonly createdByType: 'staff' | 'customer';
  readonly createdBy: string;
  readonly createdByName: string;
  readonly firedAt: Date | null;
  readonly doneAt: Date | null;
}

interface Raw {
  id: string;
  conversation_id: string;
  message_id: string | null;
  title: string;
  remind_at: Date;
  anchor_at: Date;
  repeat: ChatReminderRepeat;
  audience: ChatReminderAudience;
  created_by_type: 'staff' | 'customer';
  created_by: string;
  created_by_name: string;
  fired_at: Date | null;
  done_at: Date | null;
}

const COLUMNS = `id, conversation_id, message_id, title, remind_at, anchor_at, repeat, audience, created_by_type, created_by, created_by_name, fired_at, done_at`;

/** Giải mã nội dung nhắc (`title`, mã hoá khi lưu) của các dòng vừa đọc. */
async function openRaw(db: store.Db, rows: readonly Raw[]): Promise<Raw[]> {
  const cipher = await store.messageCipher(db);
  return rows.map((raw) => ({ ...raw, title: cipher.open(store.CONNECT_FIELDS.reminderTitle, raw.title) }));
}

function fromRaw(raw: Raw): ConnectReminderRow {
  return {
    id: raw.id,
    conversationId: raw.conversation_id,
    messageId: raw.message_id,
    title: raw.title,
    remindAt: raw.remind_at,
    anchorAt: raw.anchor_at,
    repeat: raw.repeat,
    audience: raw.audience,
    createdByType: raw.created_by_type,
    createdBy: raw.created_by,
    createdByName: raw.created_by_name || (raw.created_by_type === 'staff' ? 'Nhân viên' : 'Khách'),
    firedAt: raw.fired_at,
    doneAt: raw.done_at,
  };
}

const mine = (row: Pick<ConnectReminderRow, 'createdByType' | 'createdBy'>, viewer: Viewer) => row.createdByType === viewer.type && row.createdBy === viewer.id;

export class ConnectReminders {
  constructor(
    private readonly databases: ConnectDatabases,
    private readonly chat: ReminderChatPort,
    private readonly now: () => Date = () => new Date(),
    private readonly newId: () => string = randomUUID,
  ) {}

  async list(tenantId: string, viewer: Viewer, conversationId: unknown): Promise<ChatReminderList> {
    const pool = await this.databases.pool(tenantId);
    const access = await this.chat.access(tenantId, viewer, conversationId, pool);
    try {
      const result = await pool.query<Raw>(
        `SELECT ${COLUMNS} FROM connect_schema.reminders
          WHERE conversation_id = $1 AND (audience = 'ALL' OR (created_by_type = $2 AND created_by = $3))
          ORDER BY (done_at IS NOT NULL), remind_at, created_at
          LIMIT 300`,
        [access.conversation.id, viewer.type, viewer.id],
      );
      return { reminders: (await openRaw(pool, result.rows)).map((raw) => this.view(fromRaw(raw), viewer, access)) };
    } catch (error) {
      // Chưa chạy migration thì danh sách rỗng: không làm hỏng khung chat.
      if (isMissingReminderTable(error)) return { reminders: [] };
      throw error;
    }
  }

  async create(tenantId: string, viewer: Viewer, conversationId: unknown, input: unknown): Promise<ChatReminder> {
    const body = (input ?? {}) as Record<string, unknown>;
    const title = cleanReminderTitle(body['title']);
    const repeat = body['repeat'] === undefined ? 'NONE' : parseRepeat(body['repeat']);
    const audience = body['audience'] === undefined ? 'SELF' : parseAudience(body['audience'], viewer);
    const anchorAt = parseTime(body['remindAt']);
    const now = this.now();
    if (anchorAt.getTime() - now.getTime() > MAX_AHEAD_MS) throw new BadRequestException('Giờ hẹn quá xa (tối đa 5 năm).');
    const remindAt = this.firstOccurrence(anchorAt, repeat, now);
    const messageId = body['messageId'] === undefined || body['messageId'] === null ? null : requireUuid(body['messageId'], 'Mã tin nhắn');
    const id = this.newId();
    try {
      await this.databases.transaction(tenantId, async (db) => {
        const access = await this.chat.access(tenantId, viewer, conversationId, db);
        this.chat.assertActive(access);
        await db.query(`SELECT id FROM connect_schema.conversations WHERE id = $1 FOR UPDATE`, [access.conversation.id]);
        if (messageId) await this.assertMessage(tenantId, db, viewer, access.conversation.id, messageId);
        const open = await db.query<{ n: string }>(`SELECT count(*) AS n FROM connect_schema.reminders WHERE conversation_id = $1 AND done_at IS NULL`, [access.conversation.id]);
        if (Number(open.rows[0]?.n ?? 0) >= CHAT_REMINDER_MAX_OPEN_PER_CONVERSATION) {
          throw new ConflictException(`Cuộc trò chuyện này đã có ${CHAT_REMINDER_MAX_OPEN_PER_CONVERSATION} nhắc hẹn chưa hoàn thành. Hãy xoá bớt.`);
        }
        await db.query(
          `INSERT INTO connect_schema.reminders (id, conversation_id, message_id, title, anchor_at, remind_at, repeat, audience, created_by_type, created_by, created_by_name)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [id, access.conversation.id, messageId, (await store.messageCipher(db)).seal(store.CONNECT_FIELDS.reminderTitle, title), anchorAt, remindAt, repeat, audience, viewer.type, viewer.id, viewer.name.slice(0, 200)],
        );
      });
    } catch (error) {
      if (isMissingReminderTable(error)) throw unavailable();
      throw error;
    }
    return this.load(tenantId, viewer, id);
  }

  async update(tenantId: string, viewer: Viewer, reminderId: unknown, input: unknown): Promise<ChatReminder> {
    const id = requireUuid(reminderId, 'Mã nhắc hẹn');
    const body = (input ?? {}) as Record<string, unknown>;
    const wantsTitle = body['title'] !== undefined;
    const wantsTime = body['remindAt'] !== undefined;
    const wantsRepeat = body['repeat'] !== undefined;
    const wantsAudience = body['audience'] !== undefined;
    const wantsDone = body['done'] !== undefined;
    if (!wantsTitle && !wantsTime && !wantsRepeat && !wantsAudience && !wantsDone) throw new BadRequestException('Không có gì để cập nhật.');
    if (wantsDone && typeof body['done'] !== 'boolean') throw new BadRequestException('Trạng thái hoàn thành không hợp lệ.');
    if (wantsDone && (wantsTime || wantsRepeat)) throw new BadRequestException('Đổi giờ hoặc kiểu lặp không đi kèm đánh dấu hoàn thành.');
    const title = wantsTitle ? cleanReminderTitle(body['title']) : undefined;
    const audience = wantsAudience ? parseAudience(body['audience'], viewer) : undefined;
    try {
      await this.databases.transaction(tenantId, async (db) => {
        const { current, access } = await this.manageable(tenantId, db, viewer, id, 'sửa');
        this.chat.assertActive(access);
        const sets: string[] = ['updated_at = now()'];
        const values: unknown[] = [id];
        const add = (sql: string, value: unknown) => {
          values.push(value);
          sets.push(sql.replace('?', `$${values.length}`));
        };
        if (title !== undefined) add('title = ?', (await store.messageCipher(db)).seal(store.CONNECT_FIELDS.reminderTitle, title));
        if (audience !== undefined) {
          // Nhắc của khách luôn là "Nhắc tôi" (ràng buộc ở DB); nhân viên quản lý nhóm sửa nhắc của khách cũng không đổi được.
          if (audience === 'ALL' && current.createdByType !== 'staff') throw new BadRequestException('Nhắc của khách chỉ gửi cho chính khách.');
          add('audience = ?', audience);
        }
        if (wantsTime || wantsRepeat) {
          const repeat = wantsRepeat ? parseRepeat(body['repeat']) : current.repeat;
          const anchorAt = wantsTime ? parseTime(body['remindAt']) : current.anchorAt;
          const now = this.now();
          if (anchorAt.getTime() - now.getTime() > MAX_AHEAD_MS) throw new BadRequestException('Giờ hẹn quá xa (tối đa 5 năm).');
          add('anchor_at = ?', anchorAt);
          add('remind_at = ?', this.firstOccurrence(anchorAt, repeat, now));
          add('repeat = ?', repeat);
          sets.push('fired_at = NULL', 'done_at = NULL');
        }
        if (wantsDone) sets.push(body['done'] ? 'done_at = now()' : 'done_at = NULL');
        await db.query(`UPDATE connect_schema.reminders SET ${sets.join(', ')} WHERE id = $1`, values);
      });
    } catch (error) {
      if (isMissingReminderTable(error)) throw unavailable();
      throw error;
    }
    return this.load(tenantId, viewer, id);
  }

  async remove(tenantId: string, viewer: Viewer, reminderId: unknown): Promise<void> {
    const id = requireUuid(reminderId, 'Mã nhắc hẹn');
    try {
      await this.databases.transaction(tenantId, async (db) => {
        await this.manageable(tenantId, db, viewer, id, 'xoá');
        await db.query(`DELETE FROM connect_schema.reminders WHERE id = $1`, [id]);
      });
    } catch (error) {
      if (isMissingReminderTable(error)) throw unavailable();
      throw error;
    }
  }

  /** Nhắc người này được sửa/xoá: phải vào được hội thoại; "Nhắc tôi" của người khác coi như không có; người tạo hoặc nhân viên quản lý nhóm. */
  private async manageable(tenantId: string, db: store.Db, viewer: Viewer, id: string, verb: string) {
    const found = await db.query<Raw>(`SELECT ${COLUMNS} FROM connect_schema.reminders WHERE id = $1 FOR UPDATE`, [id]);
    if (!found.rows[0]) throw new NotFoundException('Không tìm thấy nhắc hẹn.');
    const current = fromRaw((await openRaw(db, found.rows))[0] as Raw);
    let access: Access;
    try {
      access = await this.chat.access(tenantId, viewer, current.conversationId, db);
    } catch (error) {
      if (error instanceof NotFoundException) throw new NotFoundException('Không tìm thấy nhắc hẹn.');
      throw error;
    }
    if (current.audience === 'SELF' && !mine(current, viewer)) throw new NotFoundException('Không tìm thấy nhắc hẹn.');
    if (!this.canManage(current, viewer, access)) throw new ForbiddenException(`Chỉ người tạo nhắc hẹn hoặc người quản lý nhóm mới ${verb} được.`);
    return { current, access };
  }

  private canManage(row: ConnectReminderRow, viewer: Viewer, access: Access): boolean {
    if (mine(row, viewer)) return true;
    return viewer.type === 'staff' && row.audience === 'ALL' && access.conversation.kind === 'group' && access.admin;
  }

  /** Tin được nhắc phải thuộc đúng hội thoại, chưa thu hồi; khách: chưa tự xoá. */
  private async assertMessage(tenantId: string, db: store.Db, viewer: Viewer, conversationId: string, messageId: string): Promise<void> {
    const message = await store.messageById(db, conversationId, messageId);
    if (!message || message.deleted_at || message.kind === 'system') throw new BadRequestException('Tin nhắn không thuộc cuộc trò chuyện này.');
    if (await this.chat.privacy.expired(tenantId, db, messageId)) throw new BadRequestException('Tin nhắn không thuộc cuộc trò chuyện này.');
  }

  /** Giờ hẹn thực tế của lần đầu: nhắc không lặp phải ở tương lai; nhắc lặp có giờ gốc đã qua thì lấy lần kế tiếp. */
  private firstOccurrence(anchorAt: Date, repeat: ChatReminderRepeat, now: Date): Date {
    if (anchorAt.getTime() > now.getTime()) return anchorAt;
    if (repeat === 'NONE') throw new BadRequestException('Giờ hẹn phải ở tương lai.');
    return nextChatReminderOccurrence(anchorAt, repeat, now) as Date;
  }

  private async load(tenantId: string, viewer: Viewer, id: string): Promise<ChatReminder> {
    const pool = await this.databases.pool(tenantId);
    const found = await pool.query<Raw>(`SELECT ${COLUMNS} FROM connect_schema.reminders WHERE id = $1`, [id]);
    if (!found.rows[0]) throw new NotFoundException('Không tìm thấy nhắc hẹn.');
    const row = fromRaw((await openRaw(pool, found.rows))[0] as Raw);
    const access = await this.chat.access(tenantId, viewer, row.conversationId, pool);
    return this.view(row, viewer, access);
  }

  private view(row: ConnectReminderRow, viewer: Viewer, access: Access): ChatReminder {
    return {
      id: row.id,
      conversationId: row.conversationId,
      messageId: row.messageId,
      title: row.title,
      remindAt: row.remindAt.toISOString(),
      repeat: row.repeat,
      audience: row.audience,
      createdBy: row.createdBy,
      createdByName: row.createdByName,
      done: row.doneAt !== null,
      fired: row.firedAt !== null && row.firedAt.getTime() >= row.remindAt.getTime(),
      canManage: this.canManage(row, viewer, access),
    };
  }
}
