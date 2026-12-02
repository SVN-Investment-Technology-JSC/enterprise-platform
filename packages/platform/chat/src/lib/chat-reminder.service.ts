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
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import * as reminders from './chat-reminder.store.js';
import * as store from './chat.store.js';
import type { ChatDatabases } from './chat.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
/** Không cho hẹn xa hơn chừng này (nhập nhầm năm). */
const MAX_AHEAD_MS = 5 * 365 * 24 * 60 * 60 * 1000;

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Nhắc hẹn chưa sẵn sàng cho doanh nghiệp của bạn, vui lòng thử lại sau khi hệ thống được cập nhật.',
  );
}

function uuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new BadRequestException(`${field} không hợp lệ.`);
  return value.toLowerCase();
}

export function cleanReminderTitle(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequestException('Nhập nội dung nhắc hẹn.');
  const title = value.replace(/\s+/g, ' ').trim();
  if (!title) throw new BadRequestException('Nhập nội dung nhắc hẹn.');
  if (CONTROL_CHARS.test(title)) throw new BadRequestException('Nội dung nhắc hẹn không hợp lệ.');
  if (title.length > CHAT_REMINDER_TITLE_MAX) {
    throw new BadRequestException(`Nội dung nhắc hẹn tối đa ${CHAT_REMINDER_TITLE_MAX} ký tự.`);
  }
  return title;
}

function parseTime(value: unknown): Date {
  const date = typeof value === 'string' ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) throw new BadRequestException('Giờ hẹn không hợp lệ.');
  // Làm tròn về phút: giây lẻ do trình duyệt sinh ra không có nghĩa với người dùng.
  date.setUTCSeconds(0, 0);
  return date;
}

function parseRepeat(value: unknown): ChatReminderRepeat {
  if (!isChatReminderRepeat(value)) throw new BadRequestException('Kiểu lặp lại không hợp lệ.');
  return value;
}

function parseAudience(value: unknown): ChatReminderAudience {
  if (!isChatReminderAudience(value)) throw new BadRequestException('Đối tượng nhận thông báo không hợp lệ.');
  return value;
}

/**
 * Nhắc hẹn trong chat nội bộ (kiểu Zalo). Quyền: chỉ thành viên hội thoại (cuộc chung: mọi người) thấy và tạo; nhắc
 * "chỉ mình tôi" của người khác không lộ; người tạo (hoặc chủ nhóm) sửa/xoá. Việc đến giờ do worker quét
 * (`sweepChatReminders`), không nằm ở đây.
 */
export class ChatReminderService {
  constructor(
    private readonly databases: ChatDatabases,
    private readonly now: () => Date = () => new Date(),
    private readonly newId: () => string = randomUUID,
  ) {}

  async list(principal: TenantUserPrincipal, conversationId: unknown): Promise<ChatReminderList> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const pool = await this.databases.pool(principal.tenantId);
    try {
      const { owner } = await this.access(pool, principal, id);
      const rows = await reminders.listReminders(pool, id, principal.userId);
      return { reminders: rows.map((row) => this.view(row, principal.userId, owner)) };
    } catch (error) {
      // Chưa chạy migration thì danh sách rỗng: không làm hỏng khung chat.
      if (reminders.isMissingReminderTable(error)) return { reminders: [] };
      throw error;
    }
  }

  async create(principal: TenantUserPrincipal, conversationId: unknown, input: unknown): Promise<ChatReminder> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const body = (input ?? {}) as Record<string, unknown>;
    const title = cleanReminderTitle(body['title']);
    const repeat = body['repeat'] === undefined ? 'NONE' : parseRepeat(body['repeat']);
    const audience = body['audience'] === undefined ? 'SELF' : parseAudience(body['audience']);
    const anchorAt = parseTime(body['remindAt']);
    const now = this.now();
    if (anchorAt.getTime() - now.getTime() > MAX_AHEAD_MS) throw new BadRequestException('Giờ hẹn quá xa (tối đa 5 năm).');
    // Nhắc không lặp phải ở tương lai; nhắc lặp có giờ gốc trong quá khứ thì bắt đầu từ lần kế tiếp.
    const remindAt = this.firstOccurrence(anchorAt, repeat, now);
    const messageId = body['messageId'] === undefined || body['messageId'] === null ? null : uuid(body['messageId'], 'Mã tin nhắn');
    const reminderId = this.newId();
    try {
      await this.databases.transaction(principal.tenantId, async (db) => {
        const { conversation } = await this.access(db, principal, id, true);
        if (audience === 'ALL' && conversation.kind === 'company') {
          throw new BadRequestException('Nhắc hẹn ở cuộc chung toàn công ty chỉ gửi cho mình bạn.');
        }
        if (messageId) {
          const message = await store.findMessage(db, messageId);
          if (!message || message.conversationId !== id) throw new BadRequestException('Tin nhắn không thuộc cuộc trò chuyện này.');
        }
        if ((await reminders.countOpenReminders(db, id)) >= CHAT_REMINDER_MAX_OPEN_PER_CONVERSATION) {
          throw new ConflictException(`Cuộc trò chuyện này đã có ${CHAT_REMINDER_MAX_OPEN_PER_CONVERSATION} nhắc hẹn chưa hoàn thành. Hãy xoá bớt.`);
        }
        await reminders.insertReminder(db, {
          id: reminderId,
          conversationId: id,
          messageId,
          title,
          anchorAt,
          remindAt,
          repeat,
          audience,
          createdBy: principal.userId,
        });
      });
    } catch (error) {
      if (reminders.isMissingReminderTable(error)) throw unavailable();
      throw error;
    }
    return this.load(principal, reminderId);
  }

  async update(principal: TenantUserPrincipal, reminderId: unknown, input: unknown): Promise<ChatReminder> {
    const id = uuid(reminderId, 'Mã nhắc hẹn');
    const body = (input ?? {}) as Record<string, unknown>;
    const wantsTitle = body['title'] !== undefined;
    const wantsTime = body['remindAt'] !== undefined;
    const wantsRepeat = body['repeat'] !== undefined;
    const wantsAudience = body['audience'] !== undefined;
    const wantsDone = body['done'] !== undefined;
    if (!wantsTitle && !wantsTime && !wantsRepeat && !wantsAudience && !wantsDone) {
      throw new BadRequestException('Không có gì để cập nhật.');
    }
    if (wantsDone && typeof body['done'] !== 'boolean') throw new BadRequestException('Trạng thái hoàn thành không hợp lệ.');
    if (wantsDone && (wantsTime || wantsRepeat)) throw new BadRequestException('Đổi giờ hoặc kiểu lặp không đi kèm đánh dấu hoàn thành.');
    const title = wantsTitle ? cleanReminderTitle(body['title']) : undefined;
    const audience = wantsAudience ? parseAudience(body['audience']) : undefined;
    try {
      await this.databases.transaction(principal.tenantId, async (db) => {
        const current = await reminders.findReminder(db, id, true);
        if (!current) throw new NotFoundException('Không tìm thấy nhắc hẹn.');
        const { conversation, owner } = await this.access(db, principal, current.conversationId, true);
        // Nhắc "chỉ mình tôi" của người khác coi như không tồn tại.
        if (current.audience === 'SELF' && current.createdBy !== principal.userId) throw new NotFoundException('Không tìm thấy nhắc hẹn.');
        if (current.createdBy !== principal.userId && !owner) throw new ForbiddenException('Chỉ người tạo nhắc hẹn hoặc chủ nhóm mới sửa được.');
        if (audience === 'ALL' && conversation.kind === 'company') {
          throw new BadRequestException('Nhắc hẹn ở cuộc chung toàn công ty chỉ gửi cho mình bạn.');
        }
        let timing: { anchorAt: Date; remindAt: Date; repeat: ChatReminderRepeat } | undefined;
        if (wantsTime || wantsRepeat) {
          const repeat = wantsRepeat ? parseRepeat(body['repeat']) : current.repeat;
          const anchorAt = wantsTime ? parseTime(body['remindAt']) : current.anchorAt;
          const now = this.now();
          if (anchorAt.getTime() - now.getTime() > MAX_AHEAD_MS) throw new BadRequestException('Giờ hẹn quá xa (tối đa 5 năm).');
          // Đổi kiểu lặp mà giữ giờ cũ: tính lần kế sau bây giờ; đổi giờ thì giờ mới phải ở tương lai (trừ khi lặp).
          timing = { anchorAt, remindAt: this.firstOccurrence(anchorAt, repeat, now), repeat };
        }
        await reminders.updateReminder(db, id, {
          ...(title !== undefined ? { title } : {}),
          ...(audience !== undefined ? { audience } : {}),
          ...(timing ? { timing } : {}),
          ...(wantsDone ? { done: body['done'] as boolean } : {}),
        });
      });
    } catch (error) {
      if (reminders.isMissingReminderTable(error)) throw unavailable();
      throw error;
    }
    return this.load(principal, id);
  }

  async remove(principal: TenantUserPrincipal, reminderId: unknown): Promise<void> {
    const id = uuid(reminderId, 'Mã nhắc hẹn');
    try {
      await this.databases.transaction(principal.tenantId, async (db) => {
        const current = await reminders.findReminder(db, id, true);
        if (!current) throw new NotFoundException('Không tìm thấy nhắc hẹn.');
        const { owner } = await this.access(db, principal, current.conversationId, true);
        if (current.audience === 'SELF' && current.createdBy !== principal.userId) throw new NotFoundException('Không tìm thấy nhắc hẹn.');
        if (current.createdBy !== principal.userId && !owner) throw new ForbiddenException('Chỉ người tạo nhắc hẹn hoặc chủ nhóm mới xoá được.');
        await reminders.removeReminder(db, id);
      });
    } catch (error) {
      if (reminders.isMissingReminderTable(error)) throw unavailable();
      throw error;
    }
  }

  /** Giờ hẹn thực tế của lần đầu: nhắc không lặp phải ở tương lai; nhắc lặp có giờ gốc đã qua thì lấy lần kế tiếp. */
  private firstOccurrence(anchorAt: Date, repeat: ChatReminderRepeat, now: Date): Date {
    if (anchorAt.getTime() > now.getTime()) return anchorAt;
    if (repeat === 'NONE') throw new BadRequestException('Giờ hẹn phải ở tương lai.');
    return nextChatReminderOccurrence(anchorAt, repeat, now) as Date;
  }

  /** Quyền truy cập hội thoại như `ChatService`: thành viên đang ở trong nhóm, hoặc cuộc chung toàn công ty. */
  private async access(db: store.ChatDb, principal: TenantUserPrincipal, conversationId: string, lock = false) {
    const conversation = await store.findConversation(db, conversationId, lock);
    if (!conversation) throw new NotFoundException('Không tìm thấy cuộc trò chuyện.');
    const member = await store.membershipOf(db, conversationId, principal.userId);
    if (conversation.kind !== 'company' && (!member || member.leftAt)) throw new NotFoundException('Không tìm thấy cuộc trò chuyện.');
    // Chủ nhóm = chủ cuộc nhóm; chat 1-1 và cuộc chung không có chủ nên chỉ người tạo mới sửa.
    return { conversation, owner: conversation.kind === 'group' && member?.role === 'owner' && !member.leftAt };
  }

  private async load(principal: TenantUserPrincipal, reminderId: string): Promise<ChatReminder> {
    const pool = await this.databases.pool(principal.tenantId);
    const row = await reminders.findReminder(pool, reminderId);
    if (!row) throw new NotFoundException('Không tìm thấy nhắc hẹn.');
    const { owner } = await this.access(pool, principal, row.conversationId);
    return this.view(row, principal.userId, owner);
  }

  private view(row: reminders.ReminderRow, viewerId: string, owner: boolean): ChatReminder {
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
      canManage: row.createdBy === viewerId || owner,
    };
  }
}
