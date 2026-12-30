import { randomBytes, randomUUID } from 'node:crypto';
import {
  CHAT_MAX_GROUP_MEMBERS,
  CHAT_MAX_PINNED_NOTES,
  CHAT_NOTE_BODY_MAX,
  CHAT_NOTE_TITLE_MAX,
  CHAT_POLL_MAX_OPTIONS,
  CHAT_POLL_MIN_OPTIONS,
  CHAT_POLL_OPTION_MAX,
  CHAT_POLL_QUESTION_MAX,
  DEFAULT_CHAT_GROUP_SETTINGS,
  isChatGroupAdmin,
  type ChatConversationView,
  type ChatGroupInfo,
  type ChatGroupSettings,
  type ChatJoinPreview,
  type ChatJoinResult,
  type ChatNoteView,
  type ChatPollView,
  type ChatSystemEvent,
  type CoreChatChange,
  type CreateChatPollRequest,
  type SaveChatNoteRequest,
  type UpdateChatGroupSettingsRequest,
} from '@enterprise-platform/contracts-chat';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { writeChatSignal } from './chat-events.js';
import * as group from './chat-group.store.js';
import { effectiveMembership, mayPin, mayRemove } from './chat-group-policy.js';
import * as store from './chat.store.js';
import type { ChatDatabases } from './chat.service.js';
import type { ChatDb, ConversationRecord, MembershipRecord } from './chat.store.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{16,48}$/;

function uuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new BadRequestException(`${field} không hợp lệ.`);
  return value.toLowerCase();
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException('Tính năng này chưa sẵn sàng cho doanh nghiệp của bạn, vui lòng thử lại sau khi hệ thống được cập nhật.');
}

function oneLine(value: unknown, field: string, max: number, required = true): string {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (required && !text) throw new BadRequestException(`Nhập ${field}.`);
  if (text.length > max) throw new BadRequestException(`${field[0].toUpperCase()}${field.slice(1)} tối đa ${max} ký tự.`);
  return text;
}

interface GroupAccess {
  readonly conversation: ConversationRecord;
  readonly member: MembershipRecord;
}

/**
 * Quản lý nhóm kiểu Zalo: vai trò (trưởng/phó nhóm), thiết lập nhóm, liên kết mời, duyệt thành viên, ghi chú, bình chọn.
 * Quyền là quyền TRONG NHÓM (vai trò của người gọi), không dùng khoá catalog. Mọi thao tác ghi vào bảng/cột của migration 0056 chịu
 * được tenant chưa chạy migration: trả 503 kèm thông báo (đọc ra rỗng/mặc định).
 */
export class ChatGroupService {
  constructor(
    private readonly databases: ChatDatabases,
    private readonly now: () => Date = () => new Date(),
    private readonly newId: () => string = randomUUID,
    /** Tenant đã có bảng "Xoá chỉ ở phía tôi" (migration 0095): tin cuối của cuộc trả về bỏ tin người xem đã ẩn (`ChatService.actionsReady`). */
    private readonly hidesReady: (db: ChatDb, tenantId: string) => Promise<boolean> = async () => false,
  ) {}

  /* ------------------------------ Thông tin nhóm ------------------------------ */

  async info(principal: TenantUserPrincipal, conversationId: string): Promise<ChatGroupInfo> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const pool = await this.databases.pool(principal.tenantId);
    const { member } = await this.access(pool, principal, id);
    const admin = isChatGroupAdmin(member.role);
    const [settings, members, inviteToken, joinRequests] = await Promise.all([
      group.readGroupSettings(pool, id),
      group.groupMembers(pool, id),
      group.readInviteToken(pool, id),
      admin ? group.listJoinRequests(pool, id) : Promise.resolve([]),
    ]);
    return { settings, members, inviteToken, joinRequests };
  }

  /** Trưởng/phó nhóm đổi thiết lập nhóm (chỉ khoá gửi lên). */
  async updateSettings(principal: TenantUserPrincipal, conversationId: string, input: UpdateChatGroupSettingsRequest): Promise<ChatGroupInfo> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const patch: Partial<Record<keyof ChatGroupSettings, boolean>> = {};
    for (const key of Object.keys(DEFAULT_CHAT_GROUP_SETTINGS) as (keyof ChatGroupSettings)[]) {
      const value = (input as Record<string, unknown> | undefined)?.[key];
      if (value === undefined) continue;
      if (typeof value !== 'boolean') throw new BadRequestException('Thiết lập nhóm không hợp lệ.');
      patch[key] = value;
    }
    if (Object.keys(patch).length === 0) throw new BadRequestException('Không có thiết lập nào để đổi.');
    await this.write(principal, async (db) => {
      const { conversation, member } = await this.access(db, principal, id, true);
      this.requireAdmin(member, 'đổi thiết lập nhóm');
      const next = { ...(await group.readGroupSettings(db, id)), ...patch };
      await group.writeGroupSettings(db, id, next);
      await this.signalMembers(db, principal, conversation.id, 'conversation.updated');
    });
    return this.info(principal, id);
  }

  /** Trưởng nhóm bổ nhiệm phó nhóm hoặc gỡ phó nhóm. */
  async setRole(principal: TenantUserPrincipal, conversationId: string, userId: string, role: unknown): Promise<ChatGroupInfo> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const target = uuid(userId, 'Thành viên');
    if (role !== 'deputy' && role !== 'member') throw new BadRequestException('Vai trò không hợp lệ.');
    await this.write(principal, async (db) => {
      const { member } = await this.access(db, principal, id, true);
      if (member.role !== 'owner') throw new ForbiddenException('Chỉ trưởng nhóm mới bổ nhiệm hoặc gỡ phó nhóm.');
      const current = await store.membershipOf(db, id, target);
      if (!current || current.leftAt) throw new NotFoundException('Người này không còn trong nhóm.');
      if (current.role === 'owner') throw new BadRequestException('Không đổi được vai trò của trưởng nhóm.');
      if (current.role === role) return;
      await store.setMemberRole(db, id, target, role);
      await this.systemMessage(db, principal, id, { type: 'role.changed', userId: target, role });
      await this.signalMembers(db, principal, id, 'members.changed');
    });
    return this.info(principal, id);
  }

  /** Trưởng nhóm nhường quyền: người nhận thành trưởng nhóm, người cũ thành thành viên. */
  async transferOwner(principal: TenantUserPrincipal, conversationId: string, userId: unknown): Promise<ChatGroupInfo> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const target = uuid(userId, 'Thành viên');
    if (target === principal.userId.toLowerCase()) throw new BadRequestException('Chọn một thành viên khác để nhường quyền trưởng nhóm.');
    await this.write(principal, async (db) => {
      const { member } = await this.access(db, principal, id, true);
      if (member.role !== 'owner') throw new ForbiddenException('Chỉ trưởng nhóm mới nhường được quyền trưởng nhóm.');
      const current = await store.membershipOf(db, id, target);
      if (!current || current.leftAt) throw new NotFoundException('Người này không còn trong nhóm.');
      await group.transferOwner(db, id, principal.userId, target);
      await this.systemMessage(db, principal, id, { type: 'owner.transferred', userId: target });
      await this.signalMembers(db, principal, id, 'members.changed');
    });
    return this.info(principal, id);
  }

  /** Trưởng nhóm giải tán nhóm: mọi người rời nhóm, nhóm biến khỏi danh sách. Nhóm chung toàn công ty không giải tán được (kể cả trưởng nhóm, quản trị). */
  async dissolve(principal: TenantUserPrincipal, conversationId: string): Promise<void> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    await this.databases.transaction(principal.tenantId, async (db) => {
      const { conversation, member } = await this.access(db, principal, id, true);
      if (conversation.companyWide) throw new ForbiddenException('Không giải tán được nhóm chung toàn công ty.');
      if (member.role !== 'owner') throw new ForbiddenException('Chỉ trưởng nhóm mới giải tán được nhóm.');
      const before = await store.activeMembers(db, id);
      await group.dissolve(db, id);
      await group.writeInviteToken(db, id, null).catch((error: unknown) => {
        if (!group.isMissingGroupSchema(error)) throw error;
      });
      await this.signal(db, principal, id, 'members.changed', before.map((m) => m.userId));
    });
  }

  /** Mời ra khỏi nhóm theo cấp bậc (trưởng nhóm mời được mọi người, phó nhóm chỉ mời được thành viên thường). */
  assertMayRemove(actor: MembershipRecord | null, target: MembershipRecord | null): void {
    if (!target || target.leftAt) throw new NotFoundException('Người này không còn trong nhóm.');
    if (!mayRemove(actor?.role, target.role)) {
      throw new ForbiddenException(
        actor?.role === 'deputy' ? 'Phó nhóm chỉ mời được thành viên ra khỏi nhóm.' : 'Chỉ trưởng nhóm hoặc phó nhóm mới mời được người ra khỏi nhóm.',
      );
    }
  }

  /* ------------------------------ Liên kết mời ------------------------------ */

  /** Bật liên kết mời, hoặc tạo liên kết mới (liên kết cũ hết hiệu lực). */
  async createInvite(principal: TenantUserPrincipal, conversationId: string): Promise<ChatGroupInfo> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    await this.write(principal, async (db) => {
      const { member } = await this.access(db, principal, id, true);
      this.requireAdmin(member, 'tạo liên kết mời');
      await group.writeInviteToken(db, id, randomBytes(18).toString('base64url'));
    });
    return this.info(principal, id);
  }

  async revokeInvite(principal: TenantUserPrincipal, conversationId: string): Promise<ChatGroupInfo> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    await this.write(principal, async (db) => {
      const { member } = await this.access(db, principal, id, true);
      this.requireAdmin(member, 'tắt liên kết mời');
      await group.writeInviteToken(db, id, null);
    });
    return this.info(principal, id);
  }

  async joinPreview(principal: TenantUserPrincipal, token: string): Promise<ChatJoinPreview> {
    const target = await this.inviteTarget(principal, token);
    const pool = await this.databases.pool(principal.tenantId);
    const member = await store.membershipOf(pool, target.id, principal.userId);
    return {
      conversationId: target.id,
      title: target.title,
      memberCount: target.memberCount,
      avatarVersion: target.avatarVersion,
      joined: Boolean(member && !member.leftAt),
      pending: await group.hasJoinRequest(pool, target.id, principal.userId),
      requiresApproval: target.settings.joinApproval,
    };
  }

  async join(principal: TenantUserPrincipal, token: string): Promise<ChatJoinResult> {
    const found = await this.inviteTarget(principal, token);
    const status = await this.write(principal, async (db) => {
      const target = await store.findConversation(db, found.id, true);
      if (!target || target.kind !== 'group') throw new NotFoundException('Liên kết mời không còn hiệu lực.');
      const settings = await group.readGroupSettings(db, target.id);
      const mine = await store.membershipOf(db, target.id, principal.userId);
      if (mine && !mine.leftAt) return 'joined' as const;
      const active = await store.activeMembers(db, target.id);
      if (active.length >= CHAT_MAX_GROUP_MEMBERS) throw new BadRequestException(`Nhóm đã đủ ${CHAT_MAX_GROUP_MEMBERS} người.`);
      if (settings.joinApproval) {
        await group.addJoinRequests(db, target.id, [principal.userId], principal.userId);
        await this.signal(db, principal, target.id, 'members.changed', active.filter((m) => isChatGroupAdmin(m.role)).map((m) => m.userId));
        return 'pending' as const;
      }
      await store.addMembers(db, target.id, [principal.userId]);
      await this.systemMessage(db, principal, target.id, { type: 'member.joined', viaLink: true });
      await this.signal(db, principal, target.id, 'members.changed', active.map((m) => m.userId));
      return 'joined' as const;
    });
    if (status === 'pending') return { status, conversation: null };
    return { status, conversation: await this.view(principal, found.id) };
  }

  /* ------------------------- Duyệt thành viên (nhóm bật phê duyệt) ------------------------- */

  async approveRequest(principal: TenantUserPrincipal, conversationId: string, userId: string): Promise<ChatGroupInfo> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const target = uuid(userId, 'Người xin vào');
    await this.write(principal, async (db) => {
      const { member } = await this.access(db, principal, id, true);
      this.requireAdmin(member, 'duyệt thành viên');
      if (!(await group.removeJoinRequest(db, id, target))) throw new NotFoundException('Không còn yêu cầu này.');
      const active = await store.activeMembers(db, id);
      if (active.length >= CHAT_MAX_GROUP_MEMBERS) throw new BadRequestException(`Nhóm đã đủ ${CHAT_MAX_GROUP_MEMBERS} người.`);
      const users = await store.activeUsers(db, [target]);
      const added = await store.addMembers(db, id, users.map((u) => u.id));
      if (added.length === 0) return;
      await this.systemMessage(db, principal, id, { type: 'members.added', userIds: added });
      await this.signal(db, principal, id, 'members.changed', [...active.map((m) => m.userId), ...added]);
    });
    return this.info(principal, id);
  }

  async rejectRequest(principal: TenantUserPrincipal, conversationId: string, userId: string): Promise<ChatGroupInfo> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const target = uuid(userId, 'Người xin vào');
    await this.write(principal, async (db) => {
      const { member } = await this.access(db, principal, id, true);
      this.requireAdmin(member, 'duyệt thành viên');
      await group.removeJoinRequest(db, id, target);
    });
    return this.info(principal, id);
  }

  /**
   * Thêm người vào nhóm khi người gọi là thành viên thường mà nhóm bật phê duyệt: thành yêu cầu chờ duyệt thay vì vào ngay.
   * Trả true nếu đã chuyển thành yêu cầu (nơi gọi không thêm trực tiếp nữa).
   */
  async queueIfApprovalNeeded(db: ChatDb, principal: TenantUserPrincipal, access: GroupLike, userIds: readonly string[]): Promise<boolean> {
    if (isChatGroupAdmin(access.member?.role)) return false;
    const settings = await group.readGroupSettings(db, access.conversation.id);
    if (!settings.joinApproval) return false;
    try {
      await group.addJoinRequests(db, access.conversation.id, userIds, principal.userId);
    } catch (error) {
      if (group.isMissingGroupSchema(error)) return false;
      throw error;
    }
    const active = await store.activeMembers(db, access.conversation.id);
    await this.signal(db, principal, access.conversation.id, 'members.changed', active.filter((m) => isChatGroupAdmin(m.role)).map((m) => m.userId));
    return true;
  }

  /* --------------------------------- Ghi chú --------------------------------- */

  async notes(principal: TenantUserPrincipal, conversationId: string): Promise<ChatNoteView[]> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const pool = await this.databases.pool(principal.tenantId);
    await this.access(pool, principal, id);
    return group.listNotes(pool, id);
  }

  async createNote(principal: TenantUserPrincipal, conversationId: string, input: SaveChatNoteRequest): Promise<ChatNoteView> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const title = oneLine(input?.title, 'tiêu đề', CHAT_NOTE_TITLE_MAX, false);
    const body = this.noteBody(input?.body);
    return this.write(principal, async (db) => {
      const { member } = await this.access(db, principal, id, true);
      await this.requirePin(db, member, id, 'tạo ghi chú');
      const pinned = input?.pinned === true;
      if (pinned) await this.requirePinSlot(db, id);
      const note = await group.insertNote(db, id, { title, body, pinned, userId: principal.userId });
      await this.systemMessage(db, principal, id, { type: 'note.created', title: title || body.slice(0, 60) });
      await this.signalMembers(db, principal, id, 'conversation.updated');
      return note;
    });
  }

  async updateNote(principal: TenantUserPrincipal, conversationId: string, noteId: string, input: SaveChatNoteRequest): Promise<ChatNoteView> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const note = uuid(noteId, 'Mã ghi chú');
    const title = input?.title === undefined ? undefined : oneLine(input.title, 'tiêu đề', CHAT_NOTE_TITLE_MAX, false);
    const body = input?.body === undefined ? undefined : this.noteBody(input.body);
    if (input?.pinned !== undefined && typeof input.pinned !== 'boolean') throw new BadRequestException('Ghi chú không hợp lệ.');
    return this.write(principal, async (db) => {
      const { member } = await this.access(db, principal, id, true);
      await this.requirePin(db, member, id, 'sửa ghi chú');
      const current = await group.findNote(db, id, note, true);
      if (!current) throw new NotFoundException('Không tìm thấy ghi chú.');
      if (input?.pinned === true && !current.pinned) await this.requirePinSlot(db, id);
      const updated = await group.updateNote(db, note, { title, body, pinned: input?.pinned, userId: principal.userId });
      await this.signalMembers(db, principal, id, 'conversation.updated');
      return updated;
    });
  }

  async deleteNote(principal: TenantUserPrincipal, conversationId: string, noteId: string): Promise<void> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const note = uuid(noteId, 'Mã ghi chú');
    await this.write(principal, async (db) => {
      const { member } = await this.access(db, principal, id, true);
      const current = await group.findNote(db, id, note, true);
      if (!current) throw new NotFoundException('Không tìm thấy ghi chú.');
      if (!isChatGroupAdmin(member.role) && current.createdBy.toLowerCase() !== principal.userId.toLowerCase()) {
        throw new ForbiddenException('Chỉ người tạo, trưởng nhóm hoặc phó nhóm mới xoá được ghi chú.');
      }
      await group.deleteNote(db, note);
      await this.signalMembers(db, principal, id, 'conversation.updated');
    });
  }

  private noteBody(value: unknown): string {
    const body = typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
    if (!body) throw new BadRequestException('Nhập nội dung ghi chú.');
    if (body.length > CHAT_NOTE_BODY_MAX) throw new BadRequestException(`Ghi chú tối đa ${CHAT_NOTE_BODY_MAX} ký tự.`);
    return body;
  }

  private async requirePinSlot(db: ChatDb, conversationId: string): Promise<void> {
    if ((await group.countPinnedNotes(db, conversationId)) >= CHAT_MAX_PINNED_NOTES) {
      throw new BadRequestException(`Chỉ ghim được tối đa ${CHAT_MAX_PINNED_NOTES} ghi chú. Hãy bỏ ghim bớt một ghi chú rồi thử lại.`);
    }
  }

  /* -------------------------------- Bình chọn -------------------------------- */

  async polls(principal: TenantUserPrincipal, conversationId: string): Promise<ChatPollView[]> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const pool = await this.databases.pool(principal.tenantId);
    await this.access(pool, principal, id);
    return group.listPolls(pool, id, principal.userId, this.now());
  }

  async createPoll(principal: TenantUserPrincipal, conversationId: string, input: CreateChatPollRequest): Promise<ChatPollView> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const question = oneLine(input?.question, 'câu hỏi', CHAT_POLL_QUESTION_MAX);
    const rawOptions = Array.isArray(input?.options) ? input.options : [];
    const seen = new Set<string>();
    const options: string[] = [];
    for (const raw of rawOptions) {
      const label = oneLine(raw, 'lựa chọn', CHAT_POLL_OPTION_MAX, false);
      if (!label || seen.has(label.toLowerCase())) continue;
      seen.add(label.toLowerCase());
      options.push(label);
    }
    if (options.length < CHAT_POLL_MIN_OPTIONS) throw new BadRequestException(`Bình chọn cần ít nhất ${CHAT_POLL_MIN_OPTIONS} lựa chọn khác nhau.`);
    if (options.length > CHAT_POLL_MAX_OPTIONS) throw new BadRequestException(`Bình chọn tối đa ${CHAT_POLL_MAX_OPTIONS} lựa chọn.`);
    let endsAt: string | null = null;
    if (input?.endsAt) {
      const time = Date.parse(input.endsAt);
      if (!Number.isFinite(time) || time <= this.now().getTime()) throw new BadRequestException('Hạn bình chọn phải ở tương lai.');
      endsAt = new Date(time).toISOString();
    }
    const pollId = await this.write(principal, async (db) => {
      const { member } = await this.access(db, principal, id, true);
      await this.requirePin(db, member, id, 'tạo bình chọn');
      const created = await group.insertPoll(db, id, {
        question,
        options,
        multiple: input?.multiple === true,
        allowAddOptions: input?.allowAddOptions === true,
        anonymous: input?.anonymous === true,
        endsAt,
        userId: principal.userId,
      });
      await this.systemMessage(db, principal, id, { type: 'poll.created', question });
      await this.signalMembers(db, principal, id, 'conversation.updated');
      return created;
    });
    return this.pollView(principal, id, pollId);
  }

  async vote(principal: TenantUserPrincipal, conversationId: string, pollId: string, optionIds: unknown): Promise<ChatPollView> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const poll = uuid(pollId, 'Mã bình chọn');
    if (!Array.isArray(optionIds)) throw new BadRequestException('Lựa chọn không hợp lệ.');
    const wanted = [...new Set(optionIds.map((option) => uuid(option, 'Lựa chọn')))];
    await this.write(principal, async (db) => {
      await this.access(db, principal, id, true);
      const record = await group.lockPoll(db, id, poll, this.now());
      if (!record) throw new NotFoundException('Không tìm thấy bình chọn.');
      if (record.closed) throw new ConflictException('Bình chọn đã khoá.');
      if (!record.multiple && wanted.length > 1) throw new BadRequestException('Bình chọn này chỉ chọn một lựa chọn.');
      const valid = new Set(await group.pollOptionIds(db, poll));
      if (wanted.some((option) => !valid.has(option))) throw new BadRequestException('Lựa chọn không thuộc bình chọn này.');
      await group.replaceVotes(db, poll, principal.userId, wanted);
      await this.signalMembers(db, principal, id, 'conversation.updated');
    });
    return this.pollView(principal, id, poll);
  }

  /** Thêm lựa chọn vào bình chọn cho phép thêm. */
  async addOption(principal: TenantUserPrincipal, conversationId: string, pollId: string, label: unknown): Promise<ChatPollView> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const poll = uuid(pollId, 'Mã bình chọn');
    const text = oneLine(label, 'lựa chọn', CHAT_POLL_OPTION_MAX);
    await this.write(principal, async (db) => {
      const { member } = await this.access(db, principal, id, true);
      const record = await group.lockPoll(db, id, poll, this.now());
      if (!record) throw new NotFoundException('Không tìm thấy bình chọn.');
      if (record.closed) throw new ConflictException('Bình chọn đã khoá.');
      if (!record.allowAddOptions && !isChatGroupAdmin(member.role) && record.createdBy.toLowerCase() !== principal.userId.toLowerCase()) {
        throw new ForbiddenException('Bình chọn này không cho thêm lựa chọn.');
      }
      if (record.optionCount >= CHAT_POLL_MAX_OPTIONS) throw new BadRequestException(`Bình chọn tối đa ${CHAT_POLL_MAX_OPTIONS} lựa chọn.`);
      const existing = (await group.listPolls(db, id, principal.userId, this.now(), poll))[0]?.options ?? [];
      if (existing.some((option) => option.label.toLowerCase() === text.toLowerCase())) throw new ConflictException('Lựa chọn này đã có.');
      await group.addPollOption(db, poll, text, principal.userId);
      await this.signalMembers(db, principal, id, 'conversation.updated');
    });
    return this.pollView(principal, id, poll);
  }

  /** Người tạo, trưởng nhóm hoặc phó nhóm khoá bình chọn. */
  async closePoll(principal: TenantUserPrincipal, conversationId: string, pollId: string): Promise<ChatPollView> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const poll = uuid(pollId, 'Mã bình chọn');
    await this.write(principal, async (db) => {
      const { member } = await this.access(db, principal, id, true);
      const record = await group.lockPoll(db, id, poll, this.now());
      if (!record) throw new NotFoundException('Không tìm thấy bình chọn.');
      this.requirePollOwner(member, record.createdBy, principal, 'khoá');
      await group.closePoll(db, poll, principal.userId);
      await this.signalMembers(db, principal, id, 'conversation.updated');
    });
    return this.pollView(principal, id, poll);
  }

  async deletePoll(principal: TenantUserPrincipal, conversationId: string, pollId: string): Promise<void> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const poll = uuid(pollId, 'Mã bình chọn');
    await this.write(principal, async (db) => {
      const { member } = await this.access(db, principal, id, true);
      const record = await group.lockPoll(db, id, poll, this.now());
      if (!record) throw new NotFoundException('Không tìm thấy bình chọn.');
      this.requirePollOwner(member, record.createdBy, principal, 'xoá');
      await group.deletePoll(db, poll);
      await this.signalMembers(db, principal, id, 'conversation.updated');
    });
  }

  private requirePollOwner(member: MembershipRecord, createdBy: string, principal: TenantUserPrincipal, verb: string): void {
    if (!isChatGroupAdmin(member.role) && createdBy.toLowerCase() !== principal.userId.toLowerCase()) {
      throw new ForbiddenException(`Chỉ người tạo, trưởng nhóm hoặc phó nhóm mới ${verb} được bình chọn.`);
    }
  }

  private async pollView(principal: TenantUserPrincipal, conversationId: string, pollId: string): Promise<ChatPollView> {
    const pool = await this.databases.pool(principal.tenantId);
    const [view] = await group.listPolls(pool, conversationId, principal.userId, this.now(), pollId);
    if (!view) throw new NotFoundException('Không tìm thấy bình chọn.');
    return view;
  }

  /* ---------------------------------- Chung ---------------------------------- */

  /**
   * Người gọi phải là thành viên đang ở trong NHÓM. Vai trò trả về là vai trò hiệu lực: ở nhóm chung toàn công ty, người có quyền quản
   * lý cuộc chung là thành viên thường được coi như phó nhóm (`effectiveMembership`).
   */
  private async access(db: ChatDb, principal: TenantUserPrincipal, conversationId: string, lock = false): Promise<GroupAccess> {
    const conversation = await store.findConversation(db, conversationId, lock);
    if (!conversation) throw new NotFoundException('Không tìm thấy cuộc trò chuyện.');
    const member = effectiveMembership(principal, conversation, await store.membershipOf(db, conversationId, principal.userId));
    if (!member || member.leftAt) throw new NotFoundException('Không tìm thấy cuộc trò chuyện.');
    if (conversation.kind !== 'group') throw new BadRequestException('Chỉ nhóm trò chuyện mới có mục này.');
    return { conversation, member };
  }

  private requireAdmin(member: MembershipRecord, what: string): void {
    if (!isChatGroupAdmin(member.role)) throw new ForbiddenException(`Chỉ trưởng nhóm hoặc phó nhóm mới ${what} được.`);
  }

  private async requirePin(db: ChatDb, member: MembershipRecord, conversationId: string, what: string): Promise<void> {
    if (!mayPin(member.role, await group.readGroupSettings(db, conversationId))) {
      throw new ForbiddenException(`Trưởng nhóm chỉ cho phép trưởng nhóm và phó nhóm ${what}.`);
    }
  }

  private async inviteTarget(principal: TenantUserPrincipal, token: string): Promise<group.InviteTarget> {
    if (typeof token !== 'string' || !TOKEN.test(token)) throw new NotFoundException('Liên kết mời không còn hiệu lực.');
    const pool = await this.databases.pool(principal.tenantId);
    const target = await group.findByInviteToken(pool, token);
    if (!target) throw new NotFoundException('Liên kết mời không còn hiệu lực.');
    return target;
  }

  /** Chạy một thao tác ghi trong giao dịch; thiếu cột/bảng của migration 0056 thì 503. */
  private async write<T>(principal: TenantUserPrincipal, work: (db: ChatDb) => Promise<T>): Promise<T> {
    try {
      return await this.databases.transaction(principal.tenantId, work);
    } catch (error) {
      if (group.isMissingGroupSchema(error)) throw unavailable();
      throw error;
    }
  }

  private async view(principal: TenantUserPrincipal, conversationId: string): Promise<ChatConversationView | null> {
    const pool = await this.databases.pool(principal.tenantId);
    const [view] = await store.listConversations(pool, principal.userId, conversationId, { hides: await this.hidesReady(pool, principal.tenantId) });
    return view ?? null;
  }

  private async systemMessage(db: ChatDb, principal: TenantUserPrincipal, conversationId: string, event: ChatSystemEvent): Promise<void> {
    const created = await store.insertMessage(db, {
      conversationId,
      senderId: principal.userId,
      kind: 'system',
      body: '',
      mentions: [],
      replyToId: null,
      clientId: null,
      systemEvent: event,
    });
    await store.markOwnMessage(db, conversationId, principal.userId, created.createdAt);
  }

  private async signalMembers(db: ChatDb, principal: TenantUserPrincipal, conversationId: string, change: CoreChatChange): Promise<void> {
    const members = await store.activeMembers(db, conversationId);
    await this.signal(db, principal, conversationId, change, members.map((m) => m.userId));
  }

  private signal(db: ChatDb, principal: TenantUserPrincipal, conversationId: string, change: CoreChatChange, recipients: readonly string[]): Promise<void> {
    return writeChatSignal(
      db,
      { tenantId: principal.tenantId, conversationId, messageId: null, change, actorUserId: principal.userId, audience: 'members', recipientUserIds: recipients },
      this.newId,
    );
  }
}

/** Phần của quyền truy cập cuộc mà `ChatService` đã có (tránh phụ thuộc vòng). */
export interface GroupLike {
  readonly conversation: ConversationRecord;
  readonly member: MembershipRecord | null;
}
