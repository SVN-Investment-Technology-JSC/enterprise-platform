import { randomUUID } from 'node:crypto';
import {
  WORKSPACE_CHAT_REMINDER_MAX_OPEN,
  WORKSPACE_CHAT_REMINDER_TITLE_MAX,
  isWorkspaceChatReminderAudience,
  isWorkspaceChatReminderRepeat,
  nextWorkspaceChatReminderOccurrence,
  type WorkspaceChatReminder,
  type WorkspaceChatReminderAudience,
  type WorkspaceChatReminderList,
  type WorkspaceChatReminderRepeat,
} from '@enterprise-platform/contracts-workspace';
import {
  WorkItemNotFoundError,
  WorkspaceError,
  WorkspaceSchemaNotReadyError,
  WorkspaceValidationError,
} from '../domain/workspace.error.js';
import { hasProjectRole, requireProjectRole, type ProjectAccess, type ProjectService } from './project.service.js';
import type { WorkspaceActor } from './workspace.application.js';
import type {
  ReminderEntityType,
  StoredChatReminder,
  WorkspaceChatReminderStore,
} from './workspace-chat-reminder.port.js';
import type { WorkspaceStore } from './workspace-store.port.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
/** Không cho hẹn xa hơn chừng này (nhập nhầm năm). */
const MAX_AHEAD_MS = 5 * 365 * 24 * 60 * 60 * 1000;

const notFound = () => new WorkspaceError('CHAT_REMINDER_NOT_FOUND', 'Không tìm thấy nhắc hẹn.', 404);

function entityTypeOf(value: unknown): ReminderEntityType {
  if (value === 'work_item' || value === 'project') return value;
  throw new WorkspaceValidationError('Loại cuộc trò chuyện không hỗ trợ nhắc hẹn.');
}

function uuidOf(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new WorkspaceValidationError(`${field} không hợp lệ.`);
  return value.toLowerCase();
}

export function cleanWorkspaceReminderTitle(value: unknown): string {
  if (typeof value !== 'string') throw new WorkspaceValidationError('Nhập nội dung nhắc hẹn.');
  const title = value.replace(/\s+/g, ' ').trim();
  if (!title) throw new WorkspaceValidationError('Nhập nội dung nhắc hẹn.');
  if (CONTROL_CHARS.test(title)) throw new WorkspaceValidationError('Nội dung nhắc hẹn không hợp lệ.');
  if (title.length > WORKSPACE_CHAT_REMINDER_TITLE_MAX) {
    throw new WorkspaceValidationError(`Nội dung nhắc hẹn tối đa ${WORKSPACE_CHAT_REMINDER_TITLE_MAX} ký tự.`);
  }
  return title;
}

function parseTime(value: unknown): Date {
  const date = typeof value === 'string' ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) throw new WorkspaceValidationError('Giờ hẹn không hợp lệ.');
  // Làm tròn về phút: giây lẻ do trình duyệt sinh ra không có nghĩa với người dùng.
  date.setUTCSeconds(0, 0);
  return date;
}

function parseRepeat(value: unknown): WorkspaceChatReminderRepeat {
  if (!isWorkspaceChatReminderRepeat(value)) throw new WorkspaceValidationError('Kiểu lặp lại không hợp lệ.');
  return value;
}

function parseAudience(value: unknown): WorkspaceChatReminderAudience {
  if (!isWorkspaceChatReminderAudience(value)) throw new WorkspaceValidationError('Đối tượng nhận thông báo không hợp lệ.');
  return value;
}

/**
 * Nhắc hẹn trong trao đổi của công việc hoặc trao đổi chung của dự án (kiểu Zalo). Quyền:
 * - thấy và đánh dấu hoàn thành: mọi người xem được dự án chứa nơi đó (nhắc "chỉ mình tôi" của người khác không lộ ra);
 * - tạo: từ thành viên dự án có quyền nhắn tin (như gửi tin), dự án đã lưu trữ theo cấu hình chặn/cho nhắn;
 * - sửa, xoá: người tạo, hoặc người quản lý dự án.
 * Việc đến giờ do worker quét (`sweepWorkspaceChatReminders`), không nằm ở đây.
 */
export class WorkspaceChatReminderService {
  constructor(
    private readonly reminders: WorkspaceChatReminderStore,
    private readonly store: WorkspaceStore,
    private readonly projects: ProjectService,
    private readonly now: () => Date = () => new Date(),
    private readonly newId: () => string = randomUUID,
  ) {}

  async list(actor: WorkspaceActor, entityType: unknown, entityId: unknown): Promise<WorkspaceChatReminderList> {
    const target = await this.resolve(actor, entityTypeOf(entityType), uuidOf(entityId, 'Mã cuộc trò chuyện'));
    try {
      const rows = await this.reminders.list(actor.tenantId, target.entityType, target.entityId, actor.userId);
      return { reminders: rows.map((row) => this.view(row, actor, target.access)) };
    } catch (error) {
      // Chưa chạy migration thì danh sách rỗng: không làm hỏng khung chat.
      if (error instanceof WorkspaceSchemaNotReadyError) return { reminders: [] };
      throw error;
    }
  }

  async create(actor: WorkspaceActor, entityType: unknown, entityId: unknown, input: unknown): Promise<WorkspaceChatReminder> {
    const target = await this.resolve(actor, entityTypeOf(entityType), uuidOf(entityId, 'Mã cuộc trò chuyện'));
    // Nhắn tin là ghi; `viewer` chỉ đọc.
    requireProjectRole(target.access, 'member');
    await this.projects.requireChatOpen(actor.tenantId, target.access.project);
    const body = (input ?? {}) as Record<string, unknown>;
    const title = cleanWorkspaceReminderTitle(body['title']);
    const repeat = body['repeat'] === undefined ? 'NONE' : parseRepeat(body['repeat']);
    const audience = body['audience'] === undefined ? 'SELF' : parseAudience(body['audience']);
    const anchorAt = parseTime(body['remindAt']);
    const now = this.now();
    if (anchorAt.getTime() - now.getTime() > MAX_AHEAD_MS) throw new WorkspaceValidationError('Giờ hẹn quá xa (tối đa 5 năm).');
    // Nhắc không lặp phải ở tương lai; nhắc lặp có giờ gốc trong quá khứ thì bắt đầu từ lần kế tiếp.
    const remindAt = this.firstOccurrence(anchorAt, repeat, now);
    const messageId = body['messageId'] === undefined || body['messageId'] === null ? null : uuidOf(body['messageId'], 'Mã tin nhắn');
    if (messageId) {
      const channel = await this.store.chat.findChannel(actor.tenantId, target.entityType, target.entityId);
      const message = await this.store.chat.findMessage(actor.tenantId, messageId);
      if (!channel || !message || message.channelId !== channel.id || message.isDeleted) {
        throw new WorkspaceValidationError('Tin nhắn không thuộc cuộc trò chuyện này.');
      }
    }
    const id = this.newId();
    const inserted = await this.reminders.insert(
      actor.tenantId,
      {
        id,
        entityType: target.entityType,
        entityId: target.entityId,
        projectId: target.projectId,
        messageId,
        title,
        anchorAt,
        remindAt,
        repeat,
        audience,
        createdBy: actor.userId,
        createdByName: actor.displayName,
      },
      WORKSPACE_CHAT_REMINDER_MAX_OPEN,
    );
    if (!inserted) {
      throw new WorkspaceError(
        'CHAT_REMINDER_LIMIT',
        `Cuộc trò chuyện này đã có ${WORKSPACE_CHAT_REMINDER_MAX_OPEN} nhắc hẹn chưa hoàn thành. Hãy xoá bớt.`,
        409,
      );
    }
    return this.load(actor, id);
  }

  async update(actor: WorkspaceActor, reminderId: unknown, input: unknown): Promise<WorkspaceChatReminder> {
    const id = uuidOf(reminderId, 'Mã nhắc hẹn');
    const body = (input ?? {}) as Record<string, unknown>;
    const wantsTitle = body['title'] !== undefined;
    const wantsTime = body['remindAt'] !== undefined;
    const wantsRepeat = body['repeat'] !== undefined;
    const wantsAudience = body['audience'] !== undefined;
    const wantsDone = body['done'] !== undefined;
    if (!wantsTitle && !wantsTime && !wantsRepeat && !wantsAudience && !wantsDone) {
      throw new WorkspaceValidationError('Không có gì để cập nhật.');
    }
    if (wantsDone && typeof body['done'] !== 'boolean') throw new WorkspaceValidationError('Trạng thái hoàn thành không hợp lệ.');
    if (wantsDone && (wantsTime || wantsRepeat)) {
      throw new WorkspaceValidationError('Đổi giờ hoặc kiểu lặp không đi kèm đánh dấu hoàn thành.');
    }
    const title = wantsTitle ? cleanWorkspaceReminderTitle(body['title']) : undefined;
    const audience = wantsAudience ? parseAudience(body['audience']) : undefined;

    const current = await this.reminders.find(actor.tenantId, id);
    if (!current) throw notFound();
    const target = await this.resolve(actor, current.entityType, current.entityId);
    // Nhắc "chỉ mình tôi" của người khác coi như không tồn tại.
    if (current.audience === 'SELF' && current.createdBy !== actor.userId) throw notFound();
    const onlyDone = wantsDone && !wantsTitle && !wantsAudience;
    if (!onlyDone) {
      if (current.createdBy !== actor.userId && !hasProjectRole(target.access, 'manager')) {
        throw new WorkspaceError('CHAT_REMINDER_FORBIDDEN', 'Chỉ người tạo nhắc hẹn hoặc người quản lý dự án mới sửa được.', 403);
      }
      await this.projects.requireChatOpen(actor.tenantId, target.access.project);
    }
    let timing: { anchorAt: Date; remindAt: Date; repeat: WorkspaceChatReminderRepeat } | undefined;
    if (wantsTime || wantsRepeat) {
      const repeat = wantsRepeat ? parseRepeat(body['repeat']) : current.repeat;
      const anchorAt = wantsTime ? parseTime(body['remindAt']) : current.anchorAt;
      const now = this.now();
      if (anchorAt.getTime() - now.getTime() > MAX_AHEAD_MS) throw new WorkspaceValidationError('Giờ hẹn quá xa (tối đa 5 năm).');
      // Đổi kiểu lặp mà giữ giờ cũ: tính lần kế sau bây giờ; đổi giờ thì giờ mới phải ở tương lai (trừ khi lặp).
      timing = { anchorAt, remindAt: this.firstOccurrence(anchorAt, repeat, now), repeat };
    }
    await this.reminders.update(actor.tenantId, id, {
      ...(title !== undefined ? { title } : {}),
      ...(audience !== undefined ? { audience } : {}),
      ...(timing ? { timing } : {}),
      ...(wantsDone ? { done: body['done'] as boolean } : {}),
    });
    return this.load(actor, id);
  }

  async remove(actor: WorkspaceActor, reminderId: unknown): Promise<void> {
    const id = uuidOf(reminderId, 'Mã nhắc hẹn');
    const current = await this.reminders.find(actor.tenantId, id);
    if (!current) throw notFound();
    const target = await this.resolve(actor, current.entityType, current.entityId);
    if (current.audience === 'SELF' && current.createdBy !== actor.userId) throw notFound();
    if (current.createdBy !== actor.userId && !hasProjectRole(target.access, 'manager')) {
      throw new WorkspaceError('CHAT_REMINDER_FORBIDDEN', 'Chỉ người tạo nhắc hẹn hoặc người quản lý dự án mới xoá được.', 403);
    }
    await this.reminders.remove(actor.tenantId, id);
  }

  /** Giờ hẹn thực tế của lần đầu: nhắc không lặp phải ở tương lai; nhắc lặp có giờ gốc đã qua thì lấy lần kế tiếp. */
  private firstOccurrence(anchorAt: Date, repeat: WorkspaceChatReminderRepeat, now: Date): Date {
    if (anchorAt.getTime() > now.getTime()) return anchorAt;
    if (repeat === 'NONE') throw new WorkspaceValidationError('Giờ hẹn phải ở tương lai.');
    return nextWorkspaceChatReminderOccurrence(anchorAt, repeat, now) as Date;
  }

  /**
   * Phân giải nơi chứa nhắc và quyền xem dự án chứa nó. Không dùng `project_id` do client gửi: suy ra từ công việc/dự án để
   * không ai xem hay tạo nhắc xuyên dự án. Người ngoài dự án nhận 403 như quyền đọc luồng.
   */
  private async resolve(actor: WorkspaceActor, entityType: ReminderEntityType, entityId: string) {
    if (entityType === 'project') {
      const access = await this.projects.access(actor, entityId);
      return { entityType, entityId, projectId: access.project.id, access };
    }
    const item = await this.store.workItem.findById(actor.tenantId, entityId);
    if (!item) throw new WorkItemNotFoundError(entityId);
    const access = await this.projects.access(actor, item.projectId);
    return { entityType, entityId, projectId: item.projectId, access };
  }

  private async load(actor: WorkspaceActor, reminderId: string): Promise<WorkspaceChatReminder> {
    const row = await this.reminders.find(actor.tenantId, reminderId);
    if (!row) throw notFound();
    const target = await this.resolve(actor, row.entityType, row.entityId);
    return this.view(row, actor, target.access);
  }

  private view(row: StoredChatReminder, actor: WorkspaceActor, access: ProjectAccess): WorkspaceChatReminder {
    return {
      id: row.id,
      conversationId: row.entityId,
      messageId: row.messageId,
      title: row.title,
      remindAt: row.remindAt.toISOString(),
      repeat: row.repeat,
      audience: row.audience,
      createdBy: row.createdBy,
      createdByName: row.createdByName,
      done: row.doneAt !== null,
      fired: row.firedAt !== null && row.firedAt.getTime() >= row.remindAt.getTime(),
      canManage: row.createdBy === actor.userId || hasProjectRole(access, 'manager'),
    };
  }
}
