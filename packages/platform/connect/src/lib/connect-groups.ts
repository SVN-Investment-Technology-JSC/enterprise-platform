import {
  CHAT_MAX_PINNED_NOTES,
  CHAT_NOTE_BODY_MAX,
  CHAT_NOTE_TITLE_MAX,
  CHAT_POLL_MAX_OPTIONS,
  CHAT_POLL_MIN_OPTIONS,
  CHAT_POLL_OPTION_MAX,
  CHAT_POLL_QUESTION_MAX,
  DEFAULT_CHAT_GROUP_SETTINGS,
  type ChatGroupSettings,
  type ChatMemberRole,
  type ChatNoteView,
  type ChatPollView,
  type CreateChatPollRequest,
  type SaveChatNoteRequest,
  type UpdateChatGroupSettingsRequest,
} from '@enterprise-platform/contracts-chat';
import { CONNECT_GROUP_DISSOLVED_SYSTEM_EVENT } from '@enterprise-platform/contracts-connect';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { ConnectDatabases } from './connect-deps.js';
import { writeChanged, writeNotice } from './connect-events.js';
import { recordMemberTrace, traceFromJoinRequest } from './connect-invite-trace.js';
import type { ConnectStorage } from './connect-files.js';
import type { ConnectChat, Viewer } from './connect-chat.service.js';
import { requireUuid } from './connect-messaging.js';
import * as store from './connect-store.js';

/** Quản lý nhóm nâng cao của kênh khách: trưởng/phó nhóm, thiết lập, duyệt vào nhóm, ghi chú, bình chọn, ảnh nhóm. Dùng chung cho khách và nhân viên (mirror chat nội bộ). */
export interface ConnectGroupMember {
  readonly userId: string;
  readonly type: 'staff' | 'customer';
  readonly role: ChatMemberRole;
  readonly joinedAt: string;
}

export interface ConnectGroupInfo {
  readonly settings: ChatGroupSettings;
  readonly members: readonly ConnectGroupMember[];
  /** Chỉ trưởng/phó nhóm thấy; người khác nhận mảng rỗng. */
  readonly joinRequests: ReadonlyArray<{ readonly userId: string; readonly name: string; readonly requestedAt: string }>;
  readonly canManage: boolean;
  readonly isOwner: boolean;
}

const SETTING_KEYS: ReadonlyArray<keyof ChatGroupSettings> = ['membersEditInfo', 'membersPin', 'membersPost', 'joinApproval'];
const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

export class ConnectGroups {
  constructor(
    private readonly databases: ConnectDatabases,
    private readonly chat: ConnectChat,
    private readonly storage: ConnectStorage,
  ) {}

  /** Vào nhóm (thành viên hoặc quản lý nhóm); trả về cả quyền của người xem. */
  private async group(tenantId: string, viewer: Viewer, id: unknown, edit = false) {
    const access = await this.chat.access(tenantId, viewer, id);
    if (edit && viewer.type === 'customer') await this.chat.limiter?.check('group-edit', tenantId, viewer.id);
    if (access.conversation.kind !== 'group') throw new ConflictException('Chỉ áp dụng cho nhóm.');
    // Nhóm đã giải tán: đọc (thông tin, ghi chú, bình chọn, ảnh) vẫn được, mọi thao tác ghi bị chặn.
    if (edit) this.chat.assertActive(access);
    const db = await this.databases.pool(tenantId);
    const settings: ChatGroupSettings = { ...DEFAULT_CHAT_GROUP_SETTINGS, ...(access.conversation.group_settings as object) };
    const owner = access.role === 'owner' || Boolean(viewer.groupAdmin);
    return { access, db, settings, owner, admin: access.admin };
  }

  private async names(db: store.Db, members: ReadonlyArray<{ participant_type: 'staff' | 'customer'; participant_id: string }>): Promise<Map<string, string>> {
    const staff = await store.staffNames(db, members.filter((m) => m.participant_type === 'staff').map((m) => m.participant_id));
    const customers = await db.query<{ id: string; display_name: string }>(`SELECT id, display_name FROM connect_schema.customer_accounts WHERE id = ANY($1::uuid[])`, [members.filter((m) => m.participant_type === 'customer').map((m) => m.participant_id)]);
    return new Map([...staff, ...customers.rows.map((r) => [r.id, r.display_name] as [string, string])]);
  }

  /** Tên khách theo tên gợi nhớ riêng của nhân viên đang xem (như Zalo); khách xem thì giữ nguyên. */
  private async aliased(db: store.Db, viewer: Viewer, names: Map<string, string>, customerIds: readonly string[]): Promise<Map<string, string>> {
    if (viewer.type !== 'staff') return names;
    const aliases = await store.staffCustomerAliases(db, viewer.id, customerIds);
    for (const [id, alias] of aliases) names.set(id, alias);
    return names;
  }

  private async changed(db: store.Db, tenantId: string, conversationId: string, viewer: Viewer, change: 'members' | 'conversation'): Promise<void> {
    const customers = (await store.activeParticipants(db, conversationId)).filter((m) => m.participant_type === 'customer').map((m) => m.participant_id);
    await writeChanged(db, tenantId, { conversationId, change, actorType: viewer.type, actorId: viewer.id, customerRecipientIds: customers });
  }

  async info(tenantId: string, viewer: Viewer, id: unknown): Promise<ConnectGroupInfo> {
    const { access, db, settings, owner, admin } = await this.group(tenantId, viewer, id);
    const members = await store.activeParticipants(db, access.conversation.id);
    const requests = admin
      ? (await db.query<{ customer_id: string; display_name: string; requested_at: Date }>(
          `SELECT r.customer_id, a.display_name, r.requested_at FROM connect_schema.group_join_requests r JOIN connect_schema.customer_accounts a ON a.id = r.customer_id WHERE r.conversation_id = $1 ORDER BY r.requested_at`,
          [access.conversation.id],
        )).rows
      : [];
    const joined = (await db.query<{ participant_id: string; participant_type: string; joined_at: Date }>(`SELECT participant_id, participant_type, joined_at FROM connect_schema.participants WHERE conversation_id = $1 AND left_at IS NULL`, [access.conversation.id])).rows;
    const at = new Map(joined.map((row) => [`${row.participant_type}:${row.participant_id}`, row.joined_at]));
    const requestNames = await this.aliased(db, viewer, new Map(requests.map((r) => [r.customer_id, r.display_name])), requests.map((r) => r.customer_id));
    return {
      settings,
      members: members.map((m) => ({ userId: m.participant_id, type: m.participant_type, role: m.role, joinedAt: store.iso(at.get(`${m.participant_type}:${m.participant_id}`)) ?? '' })),
      joinRequests: requests.map((r) => ({ userId: r.customer_id, name: requestNames.get(r.customer_id) ?? r.display_name, requestedAt: store.iso(r.requested_at) as string })),
      canManage: admin,
      isOwner: owner,
    };
  }

  async updateSettings(tenantId: string, viewer: Viewer, id: unknown, body: UpdateChatGroupSettingsRequest): Promise<ChatGroupSettings> {
    const { access, db, settings, admin } = await this.group(tenantId, viewer, id, true);
    if (!admin) throw new ForbiddenException('Chỉ trưởng nhóm hoặc phó nhóm được đổi thiết lập.');
    const next: Record<string, boolean> = { ...settings };
    for (const key of SETTING_KEYS) if (typeof body?.[key] === 'boolean') next[key] = body[key] as boolean;
    await this.databases.transaction(tenantId, async (tx) => {
      await tx.query(`UPDATE connect_schema.conversations SET group_settings = $2::jsonb WHERE id = $1`, [access.conversation.id, JSON.stringify(next)]);
      await store.audit(tx, { actorType: viewer.type, actorId: viewer.id, action: 'group.settings', targetType: 'conversation', targetId: access.conversation.id, detail: next });
      await this.changed(tx, tenantId, access.conversation.id, viewer, 'conversation');
    });
    void db;
    return next as unknown as ChatGroupSettings;
  }

  /** Trưởng nhóm bổ nhiệm/gỡ phó nhóm (mọi loại thành viên, kể cả khách). */
  async setRole(tenantId: string, viewer: Viewer, id: unknown, memberId: unknown, role: unknown): Promise<void> {
    const { access, owner } = await this.group(tenantId, viewer, id, true);
    if (!owner) throw new ForbiddenException('Chỉ trưởng nhóm được bổ nhiệm phó nhóm.');
    if (role !== 'deputy' && role !== 'member') throw new BadRequestException('Vai trò không hợp lệ.');
    const target = requireUuid(memberId, 'Mã thành viên');
    await this.databases.transaction(tenantId, async (tx) => {
      const found = (await store.activeParticipants(tx, access.conversation.id)).find((m) => m.participant_id === target);
      if (!found) throw new NotFoundException('Không tìm thấy thành viên.');
      if (found.role === 'owner') throw new ConflictException('Không đổi vai trò của trưởng nhóm; hãy nhường quyền trưởng nhóm.');
      await tx.query(`UPDATE connect_schema.participants SET role = $3 WHERE conversation_id = $1 AND participant_id = $2 AND left_at IS NULL`, [access.conversation.id, target, role]);
      await store.audit(tx, { actorType: viewer.type, actorId: viewer.id, action: 'group.role', targetType: 'conversation', targetId: access.conversation.id, detail: { member: target, role } });
      await this.changed(tx, tenantId, access.conversation.id, viewer, 'members');
    });
  }

  async transferOwner(tenantId: string, viewer: Viewer, id: unknown, memberId: unknown): Promise<void> {
    const { access, owner } = await this.group(tenantId, viewer, id, true);
    if (!owner) throw new ForbiddenException('Chỉ trưởng nhóm được nhường quyền.');
    const target = requireUuid(memberId, 'Mã thành viên');
    await this.databases.transaction(tenantId, async (tx) => {
      const members = await store.activeParticipants(tx, access.conversation.id);
      if (!members.some((m) => m.participant_id === target)) throw new NotFoundException('Không tìm thấy thành viên.');
      await tx.query(`UPDATE connect_schema.participants SET role = 'member' WHERE conversation_id = $1 AND role = 'owner' AND left_at IS NULL`, [access.conversation.id]);
      await tx.query(`UPDATE connect_schema.participants SET role = 'owner' WHERE conversation_id = $1 AND participant_id = $2 AND left_at IS NULL`, [access.conversation.id, target]);
      await store.audit(tx, { actorType: viewer.type, actorId: viewer.id, action: 'group.transfer-owner', targetType: 'conversation', targetId: access.conversation.id, detail: { to: target } });
      await this.changed(tx, tenantId, access.conversation.id, viewer, 'members');
    });
  }

  /**
   * Trưởng nhóm GIẢI TÁN nhóm (như chat nội bộ: chỉ trưởng nhóm, kể cả khi trưởng nhóm là khách; nhân viên quản lý nhóm muốn giải tán thì nhận quyền trưởng nhóm trước).
   * Khác chat nội bộ ở chỗ thành viên KHÔNG bị cho rời: nhóm còn trong danh sách kèm `dissolvedAt`, ai cũng đọc lại được lịch sử, nhưng không ai gửi tin hay đổi gì được nữa.
   * Ghi tin hệ thống "<tên> đã giải tán nhóm", thu hồi link mời vào nhóm, bỏ các yêu cầu chờ duyệt, báo mọi thành viên làm mới. Gọi lại khi đã giải tán: không làm gì.
   */
  async dissolve(tenantId: string, viewer: Viewer, id: unknown): Promise<void> {
    const access = await this.chat.access(tenantId, viewer, id);
    if (access.conversation.kind !== 'group') throw new ConflictException('Chỉ giải tán được nhóm.');
    if (access.role !== 'owner') throw new ForbiddenException('Chỉ trưởng nhóm mới giải tán được nhóm.');
    if (access.conversation.dissolved_at) return;
    await this.databases.transaction(tenantId, async (tx) => {
      const updated = await tx.query(`UPDATE connect_schema.conversations SET dissolved_at = now(), updated_at = now() WHERE id = $1 AND kind = 'group' AND dissolved_at IS NULL`, [access.conversation.id]);
      if (!updated.rowCount) return;
      await tx.query(`UPDATE connect_schema.customer_invitations SET revoked_at = now() WHERE group_conversation_id = $1 AND revoked_at IS NULL`, [access.conversation.id]);
      await tx.query(`DELETE FROM connect_schema.group_join_requests WHERE conversation_id = $1`, [access.conversation.id]);
      const body = `${viewer.name} đã giải tán nhóm`.slice(0, 200);
      const { row } = await store.insertMessage(tx, {
        conversationId: access.conversation.id, senderType: viewer.type, senderId: viewer.id, senderName: viewer.name, body, clientMsgId: null, kind: 'system',
        systemEvent: { type: CONNECT_GROUP_DISSOLVED_SYSTEM_EVENT },
      });
      await store.touchConversationLast(tx, access.conversation.id, body, row.created_at);
      await store.audit(tx, { actorType: viewer.type, actorId: viewer.id, action: 'group.dissolve', targetType: 'conversation', targetId: access.conversation.id });
      await this.changed(tx, tenantId, access.conversation.id, viewer, 'conversation');
    });
  }

  /**
   * Rời nhóm (khách và nhân viên là thành viên). Trưởng nhóm phải nhường quyền trước (409), để nhóm luôn có người quản lý; nhóm đã giải tán thì ai cũng rời được (bỏ nhóm
   * khỏi danh sách của mình). Không rời được hội thoại 1-1.
   */
  async leave(tenantId: string, viewer: Viewer, id: unknown): Promise<void> {
    const access = await this.chat.access(tenantId, viewer, id);
    if (access.conversation.kind !== 'group') throw new ConflictException(viewer.type === 'customer' ? 'Không thể rời hội thoại riêng với doanh nghiệp.' : 'Chỉ rời được nhóm.');
    if (!access.member) throw new ConflictException('Bạn không phải thành viên của nhóm này.');
    if (access.role === 'owner' && !access.conversation.dissolved_at) {
      throw new ConflictException('Bạn đang là trưởng nhóm: hãy nhường quyền trưởng nhóm cho thành viên khác trước khi rời nhóm (hoặc giải tán nhóm).');
    }
    await this.databases.transaction(tenantId, async (tx) => {
      if (!(await store.removeParticipant(tx, access.conversation.id, viewer.type, viewer.id))) return;
      await store.audit(tx, { actorType: viewer.type, actorId: viewer.id, action: 'group.leave', targetType: 'conversation', targetId: access.conversation.id });
      // Người còn lại làm mới danh sách thành viên; người rời (nếu là khách) làm mới danh sách hội thoại của mình.
      const customers = (await store.activeParticipants(tx, access.conversation.id)).filter((m) => m.participant_type === 'customer').map((m) => m.participant_id);
      await writeChanged(tx, tenantId, { conversationId: access.conversation.id, change: 'members', actorType: viewer.type, actorId: viewer.id, customerRecipientIds: [...new Set([...customers, ...(viewer.type === 'customer' ? [viewer.id] : [])])] });
    });
  }

  /** Duyệt hoặc từ chối khách xin vào nhóm (nhóm bật `joinApproval`). */
  async decideJoin(tenantId: string, viewer: Viewer, id: unknown, customerId: unknown, approve: boolean): Promise<void> {
    const { access, admin } = await this.group(tenantId, viewer, id, true);
    if (!admin) throw new ForbiddenException('Chỉ trưởng nhóm hoặc phó nhóm được duyệt.');
    const target = requireUuid(customerId, 'Mã khách');
    await this.databases.transaction(tenantId, async (tx) => {
      const removed = await tx.query<{ row: Record<string, unknown> }>(`DELETE FROM connect_schema.group_join_requests r WHERE r.conversation_id = $1 AND r.customer_id = $2 RETURNING to_jsonb(r) AS row`, [access.conversation.id, target]);
      if (!removed.rowCount) throw new NotFoundException('Không có yêu cầu này.');
      if (approve) {
        const account = await store.accountById(tx, target);
        if (!account || account.status !== 'active') throw new ConflictException('Khách không còn hoạt động.');
        await store.addParticipant(tx, access.conversation.id, 'customer', target);
        await store.hideHistoryBeforeNow(tx, access.conversation.id, target);
        // Chép vết người mời của yêu cầu sang thành viên (cây người mời, phần W3).
        const trace = traceFromJoinRequest(removed.rows[0]?.row);
        if (trace) await recordMemberTrace(tx, access.conversation.id, { type: 'customer', id: target }, trace);
        await writeNotice(tx, tenantId, { conversationId: access.conversation.id, kind: 'added', actorName: viewer.name, groupTitle: access.conversation.title, text: `Bạn đã được duyệt vào nhóm "${access.conversation.title ?? 'trao đổi'}"`, customerRecipientIds: [target] });
      }
      await store.audit(tx, { actorType: viewer.type, actorId: viewer.id, action: approve ? 'group.join-approve' : 'group.join-reject', targetType: 'conversation', targetId: access.conversation.id, detail: { customer: target } });
      const customers = (await store.activeParticipants(tx, access.conversation.id)).filter((m) => m.participant_type === 'customer').map((m) => m.participant_id);
      await writeChanged(tx, tenantId, { conversationId: access.conversation.id, change: 'members', actorType: viewer.type, actorId: viewer.id, customerRecipientIds: [...new Set([...customers, target])] });
    });
  }

  /** Đổi tên nhóm: trưởng/phó nhóm, hoặc thành viên khi `membersEditInfo` bật. */
  async rename(tenantId: string, viewer: Viewer, id: unknown, title: unknown): Promise<void> {
    const { access, settings, admin } = await this.group(tenantId, viewer, id, true);
    if (!admin && !settings.membersEditInfo) throw new ForbiddenException('Nhóm đang tắt quyền đổi tên của thành viên.');
    const clean = text(title, 120);
    if (!clean) throw new BadRequestException('Tên nhóm không được trống.');
    await this.databases.transaction(tenantId, async (tx) => {
      await store.setConversationTitle(tx, access.conversation.id, clean);
      await store.audit(tx, { actorType: viewer.type, actorId: viewer.id, action: 'group.rename', targetType: 'conversation', targetId: access.conversation.id });
      await this.changed(tx, tenantId, access.conversation.id, viewer, 'conversation');
    });
  }

  /* ------------------------------------ Ảnh nhóm ------------------------------------ */

  /** Đặt ảnh nhóm từ một ảnh đã tải lên (tệp của đúng nhóm, do chính người đặt tải, là ảnh, đã hoàn tất). */
  async setAvatar(tenantId: string, viewer: Viewer, id: unknown, attachmentId: unknown): Promise<{ avatarVersion: number }> {
    const { access, settings, admin } = await this.group(tenantId, viewer, id, true);
    if (!admin && !settings.membersEditInfo) throw new ForbiddenException('Nhóm đang tắt quyền đổi ảnh của thành viên.');
    const aid = requireUuid(attachmentId, 'Mã ảnh');
    return this.databases.transaction(tenantId, async (tx) => {
      const attachment = await store.attachmentById(tx, aid);
      if (!attachment || attachment.conversation_id !== access.conversation.id || attachment.uploaded_by_type !== viewer.type || attachment.uploaded_by !== viewer.id || !attachment.completed || !attachment.is_image) {
        throw new BadRequestException('Ảnh không hợp lệ.');
      }
      const result = await tx.query<{ avatar_version: number }>(
        `UPDATE connect_schema.conversations SET avatar_attachment_id = $2, avatar_version = coalesce(avatar_version, 0) + 1 WHERE id = $1 RETURNING avatar_version`,
        [access.conversation.id, aid],
      );
      await store.audit(tx, { actorType: viewer.type, actorId: viewer.id, action: 'group.avatar', targetType: 'conversation', targetId: access.conversation.id });
      await this.changed(tx, tenantId, access.conversation.id, viewer, 'conversation');
      return { avatarVersion: result.rows[0].avatar_version };
    });
  }

  async removeAvatar(tenantId: string, viewer: Viewer, id: unknown): Promise<void> {
    const { access, settings, admin } = await this.group(tenantId, viewer, id, true);
    if (!admin && !settings.membersEditInfo) throw new ForbiddenException('Nhóm đang tắt quyền đổi ảnh của thành viên.');
    await this.databases.transaction(tenantId, async (tx) => {
      await tx.query(`UPDATE connect_schema.conversations SET avatar_attachment_id = NULL, avatar_version = NULL WHERE id = $1`, [access.conversation.id]);
      await this.changed(tx, tenantId, access.conversation.id, viewer, 'conversation');
    });
  }

  async avatarUrl(tenantId: string, viewer: Viewer, id: unknown): Promise<{ url: string; version: number }> {
    const { access, db } = await this.group(tenantId, viewer, id);
    const row = (await db.query<{ avatar_attachment_id: string | null; avatar_version: number | null }>(`SELECT avatar_attachment_id, avatar_version FROM connect_schema.conversations WHERE id = $1`, [access.conversation.id])).rows[0];
    if (!row?.avatar_attachment_id) throw new NotFoundException('Nhóm chưa có ảnh.');
    const attachment = await store.attachmentById(db, row.avatar_attachment_id);
    if (!attachment) throw new NotFoundException('Nhóm chưa có ảnh.');
    const url = await this.storage.createDownloadUrl(attachment.storage_key, 120, { inline: true, contentType: attachment.content_type, fileName: attachment.file_name });
    return { url, version: row.avatar_version ?? 0 };
  }

  /* ------------------------------------ Ghi chú ------------------------------------ */

  private noteView(cipher: store.MessageCipher, row: { id: string; title: string; body: string; pinned: boolean; created_by: string; created_at: Date; updated_by: string; updated_at: Date }): ChatNoteView {
    return { id: row.id, title: cipher.open(store.CONNECT_FIELDS.noteTitle, row.title), body: cipher.open(store.CONNECT_FIELDS.noteBody, row.body), pinned: row.pinned, createdBy: row.created_by, createdAt: store.iso(row.created_at) as string, updatedBy: row.updated_by, updatedAt: store.iso(row.updated_at) as string };
  }

  async notes(tenantId: string, viewer: Viewer, id: unknown): Promise<ChatNoteView[]> {
    const { access, db } = await this.group(tenantId, viewer, id);
    const rows = await db.query<{ id: string; title: string; body: string; pinned: boolean; created_by: string; created_at: Date; updated_by: string; updated_at: Date }>(
      `SELECT id, title, body, pinned, created_by, created_at, updated_by, updated_at FROM connect_schema.group_notes WHERE conversation_id = $1 ORDER BY pinned DESC, updated_at DESC LIMIT 100`,
      [access.conversation.id],
    );
    const cipher = await store.messageCipher(db);
    return rows.rows.map((row) => this.noteView(cipher, row));
  }

  private assertCanEditShared(settings: ChatGroupSettings, admin: boolean): void {
    if (!admin && !settings.membersPin) throw new ForbiddenException('Nhóm đang tắt quyền của thành viên (ghi chú, bình chọn).');
  }

  async createNote(tenantId: string, viewer: Viewer, id: unknown, body: SaveChatNoteRequest): Promise<ChatNoteView> {
    const { access, settings, admin } = await this.group(tenantId, viewer, id, true);
    this.assertCanEditShared(settings, admin);
    const title = text(body?.title, CHAT_NOTE_TITLE_MAX);
    if (!title) throw new BadRequestException('Tiêu đề ghi chú không được trống.');
    const content = typeof body?.body === 'string' ? body.body.slice(0, CHAT_NOTE_BODY_MAX) : '';
    return this.databases.transaction(tenantId, async (tx) => {
      const pinned = body?.pinned === true;
      if (pinned) await this.assertPinRoom(tx, access.conversation.id, null);
      const cipher = await store.messageCipher(tx);
      const row = (await tx.query(
        `INSERT INTO connect_schema.group_notes (conversation_id, title, body, pinned, created_by_type, created_by, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $6)
         RETURNING id, title, body, pinned, created_by, created_at, updated_by, updated_at`,
        [access.conversation.id, cipher.seal(store.CONNECT_FIELDS.noteTitle, title), cipher.seal(store.CONNECT_FIELDS.noteBody, content), pinned, viewer.type, viewer.id],
      )).rows[0];
      await this.changed(tx, tenantId, access.conversation.id, viewer, 'conversation');
      return this.noteView(cipher, row);
    });
  }

  private async assertPinRoom(db: store.Db, conversationId: string, exceptId: string | null): Promise<void> {
    const count = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM connect_schema.group_notes WHERE conversation_id = $1 AND pinned AND ($2::uuid IS NULL OR id <> $2)`, [conversationId, exceptId])).rows[0]?.n ?? 0;
    if (count >= CHAT_MAX_PINNED_NOTES) throw new ConflictException(`Mỗi nhóm ghim tối đa ${CHAT_MAX_PINNED_NOTES} ghi chú.`);
  }

  async updateNote(tenantId: string, viewer: Viewer, id: unknown, noteId: unknown, body: SaveChatNoteRequest): Promise<ChatNoteView> {
    const { access, settings, admin } = await this.group(tenantId, viewer, id, true);
    this.assertCanEditShared(settings, admin);
    const nid = requireUuid(noteId, 'Mã ghi chú');
    return this.databases.transaction(tenantId, async (tx) => {
      const cipher = await store.messageCipher(tx);
      const stored = (await tx.query<{ title: string; body: string; pinned: boolean }>(`SELECT title, body, pinned FROM connect_schema.group_notes WHERE id = $1 AND conversation_id = $2 FOR UPDATE`, [nid, access.conversation.id])).rows[0];
      if (!stored) throw new NotFoundException('Không tìm thấy ghi chú.');
      const current = { ...stored, title: cipher.open(store.CONNECT_FIELDS.noteTitle, stored.title), body: cipher.open(store.CONNECT_FIELDS.noteBody, stored.body) };
      const title = body?.title === undefined ? current.title : text(body.title, CHAT_NOTE_TITLE_MAX);
      if (!title) throw new BadRequestException('Tiêu đề ghi chú không được trống.');
      const content = body?.body === undefined ? current.body : String(body.body).slice(0, CHAT_NOTE_BODY_MAX);
      const pinned = body?.pinned === undefined ? current.pinned : body.pinned === true;
      if (pinned && !current.pinned) await this.assertPinRoom(tx, access.conversation.id, nid);
      const row = (await tx.query(
        `UPDATE connect_schema.group_notes SET title = $3, body = $4, pinned = $5, updated_by = $6, updated_at = now() WHERE id = $1 AND conversation_id = $2
         RETURNING id, title, body, pinned, created_by, created_at, updated_by, updated_at`,
        [nid, access.conversation.id, cipher.seal(store.CONNECT_FIELDS.noteTitle, title), cipher.seal(store.CONNECT_FIELDS.noteBody, content), pinned, viewer.id],
      )).rows[0];
      await this.changed(tx, tenantId, access.conversation.id, viewer, 'conversation');
      return this.noteView(cipher, row);
    });
  }

  async deleteNote(tenantId: string, viewer: Viewer, id: unknown, noteId: unknown): Promise<void> {
    const { access, settings, admin } = await this.group(tenantId, viewer, id, true);
    this.assertCanEditShared(settings, admin);
    const removed = await (await this.databases.pool(tenantId)).query(`DELETE FROM connect_schema.group_notes WHERE id = $1 AND conversation_id = $2`, [requireUuid(noteId, 'Mã ghi chú'), access.conversation.id]);
    if (!removed.rowCount) throw new NotFoundException('Không tìm thấy ghi chú.');
  }

  /* ------------------------------------ Bình chọn ------------------------------------ */

  private async pollViews(db: store.Db, viewer: Viewer, conversationId: string, onlyId: string | null): Promise<ChatPollView[]> {
    const polls = (await db.query<{ id: string; question: string; multiple: boolean; allow_add_options: boolean; anonymous: boolean; ends_at: Date | null; closed_at: Date | null; created_by: string; created_at: Date }>(
      `SELECT id, question, multiple, allow_add_options, anonymous, ends_at, closed_at, created_by, created_at FROM connect_schema.polls WHERE conversation_id = $1 AND ($2::uuid IS NULL OR id = $2) ORDER BY created_at DESC LIMIT 50`,
      [conversationId, onlyId],
    )).rows;
    if (polls.length === 0) return [];
    const ids = polls.map((p) => p.id);
    const options = (await db.query<{ id: string; poll_id: string; label: string }>(`SELECT id, poll_id, label FROM connect_schema.poll_options WHERE poll_id = ANY($1::uuid[]) ORDER BY position`, [ids])).rows;
    const votes = (await db.query<{ option_id: string; poll_id: string; participant_type: string; participant_id: string }>(`SELECT option_id, poll_id, participant_type, participant_id FROM connect_schema.poll_votes WHERE poll_id = ANY($1::uuid[])`, [ids])).rows;
    const cipher = await store.messageCipher(db);
    return polls.map((poll) => {
      const mine = (v: { participant_type: string; participant_id: string }) => v.participant_type === viewer.type && v.participant_id === viewer.id;
      const pv = votes.filter((v) => v.poll_id === poll.id);
      const closed = poll.closed_at !== null || (poll.ends_at !== null && poll.ends_at.getTime() <= Date.now());
      return {
        id: poll.id, question: cipher.open(store.CONNECT_FIELDS.pollQuestion, poll.question), multiple: poll.multiple, allowAddOptions: poll.allow_add_options, anonymous: poll.anonymous, endsAt: store.iso(poll.ends_at), closed, createdBy: poll.created_by, createdAt: store.iso(poll.created_at) as string,
        voterCount: new Set(pv.map((v) => `${v.participant_type}:${v.participant_id}`)).size,
        options: options.filter((o) => o.poll_id === poll.id).map((o) => {
          const ov = pv.filter((v) => v.option_id === o.id);
          return { id: o.id, label: cipher.open(store.CONNECT_FIELDS.pollOption, o.label), voteCount: ov.length, voterIds: poll.anonymous ? [] : ov.map((v) => v.participant_id), voted: ov.some(mine) };
        }),
      };
    });
  }

  async polls(tenantId: string, viewer: Viewer, id: unknown): Promise<ChatPollView[]> {
    const { access, db } = await this.group(tenantId, viewer, id);
    return this.pollViews(db, viewer, access.conversation.id, null);
  }

  async createPoll(tenantId: string, viewer: Viewer, id: unknown, body: CreateChatPollRequest): Promise<ChatPollView> {
    const { access, settings, admin } = await this.group(tenantId, viewer, id, true);
    this.assertCanEditShared(settings, admin);
    const question = text(body?.question, CHAT_POLL_QUESTION_MAX);
    const labels = [...new Set((Array.isArray(body?.options) ? body.options : []).map((o) => text(o, CHAT_POLL_OPTION_MAX)).filter(Boolean))];
    if (!question) throw new BadRequestException('Câu hỏi bình chọn không được trống.');
    if (labels.length < CHAT_POLL_MIN_OPTIONS || labels.length > CHAT_POLL_MAX_OPTIONS) throw new BadRequestException(`Bình chọn cần từ ${CHAT_POLL_MIN_OPTIONS} đến ${CHAT_POLL_MAX_OPTIONS} lựa chọn khác nhau.`);
    const endsAt = body?.endsAt ? new Date(body.endsAt) : null;
    if (endsAt && (Number.isNaN(endsAt.getTime()) || endsAt.getTime() <= Date.now())) throw new BadRequestException('Hạn bình chọn phải ở tương lai.');
    return this.databases.transaction(tenantId, async (tx) => {
      const cipher = await store.messageCipher(tx);
      const poll = (await tx.query<{ id: string }>(
        `INSERT INTO connect_schema.polls (conversation_id, question, multiple, allow_add_options, anonymous, ends_at, created_by_type, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [access.conversation.id, cipher.seal(store.CONNECT_FIELDS.pollQuestion, question), body?.multiple === true, body?.allowAddOptions === true, body?.anonymous === true, endsAt, viewer.type, viewer.id],
      )).rows[0];
      for (const [index, label] of labels.entries()) await tx.query(`INSERT INTO connect_schema.poll_options (poll_id, label, position) VALUES ($1, $2, $3)`, [poll.id, cipher.seal(store.CONNECT_FIELDS.pollOption, label), index]);
      await this.changed(tx, tenantId, access.conversation.id, viewer, 'conversation');
      const recipients = (await store.activeParticipants(tx, access.conversation.id)).filter((m) => m.participant_type === 'customer' && !(viewer.type === 'customer' && m.participant_id === viewer.id)).map((m) => m.participant_id);
      if (recipients.length > 0) await writeNotice(tx, tenantId, { conversationId: access.conversation.id, kind: 'poll', actorName: viewer.name, groupTitle: access.conversation.title, text: `${viewer.name} tạo bình chọn: ${question}`.slice(0, 160), customerRecipientIds: recipients });
      return (await this.pollViews(tx, viewer, access.conversation.id, poll.id))[0];
    });
  }

  async vote(tenantId: string, viewer: Viewer, id: unknown, pollId: unknown, optionIds: unknown): Promise<ChatPollView> {
    const { access } = await this.group(tenantId, viewer, id, true);
    const pid = requireUuid(pollId, 'Mã bình chọn');
    const wanted = [...new Set((Array.isArray(optionIds) ? optionIds : []).map((o) => requireUuid(o, 'Mã lựa chọn')))];
    return this.databases.transaction(tenantId, async (tx) => {
      const poll = (await tx.query<{ multiple: boolean; ends_at: Date | null; closed_at: Date | null }>(`SELECT multiple, ends_at, closed_at FROM connect_schema.polls WHERE id = $1 AND conversation_id = $2 FOR UPDATE`, [pid, access.conversation.id])).rows[0];
      if (!poll) throw new NotFoundException('Không tìm thấy bình chọn.');
      if (poll.closed_at || (poll.ends_at && poll.ends_at.getTime() <= Date.now())) throw new ConflictException('Bình chọn đã đóng.');
      if (!poll.multiple && wanted.length > 1) throw new BadRequestException('Bình chọn này chỉ chọn một lựa chọn.');
      const valid = (await tx.query<{ id: string }>(`SELECT id FROM connect_schema.poll_options WHERE poll_id = $1 AND id = ANY($2::uuid[])`, [pid, wanted])).rows.length;
      if (valid !== wanted.length) throw new BadRequestException('Lựa chọn không thuộc bình chọn.');
      await tx.query(`DELETE FROM connect_schema.poll_votes WHERE poll_id = $1 AND participant_type = $2 AND participant_id = $3`, [pid, viewer.type, viewer.id]);
      for (const option of wanted) await tx.query(`INSERT INTO connect_schema.poll_votes (option_id, poll_id, participant_type, participant_id) VALUES ($1, $2, $3, $4)`, [option, pid, viewer.type, viewer.id]);
      await this.changed(tx, tenantId, access.conversation.id, viewer, 'conversation');
      return (await this.pollViews(tx, viewer, access.conversation.id, pid))[0];
    });
  }

  async addOption(tenantId: string, viewer: Viewer, id: unknown, pollId: unknown, label: unknown): Promise<ChatPollView> {
    const { access } = await this.group(tenantId, viewer, id, true);
    const pid = requireUuid(pollId, 'Mã bình chọn');
    const clean = text(label, CHAT_POLL_OPTION_MAX);
    if (!clean) throw new BadRequestException('Lựa chọn không được trống.');
    return this.databases.transaction(tenantId, async (tx) => {
      const poll = (await tx.query<{ allow_add_options: boolean; created_by: string; closed_at: Date | null; ends_at: Date | null }>(`SELECT allow_add_options, created_by, closed_at, ends_at FROM connect_schema.polls WHERE id = $1 AND conversation_id = $2 FOR UPDATE`, [pid, access.conversation.id])).rows[0];
      if (!poll) throw new NotFoundException('Không tìm thấy bình chọn.');
      if (poll.closed_at || (poll.ends_at && poll.ends_at.getTime() <= Date.now())) throw new ConflictException('Bình chọn đã đóng.');
      if (!poll.allow_add_options && poll.created_by !== viewer.id) throw new ForbiddenException('Bình chọn này không cho thêm lựa chọn.');
      const count = (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM connect_schema.poll_options WHERE poll_id = $1`, [pid])).rows[0]?.n ?? 0;
      if (count >= CHAT_POLL_MAX_OPTIONS) throw new ConflictException('Bình chọn đã đủ lựa chọn.');
      await tx.query(`INSERT INTO connect_schema.poll_options (poll_id, label, position) VALUES ($1, $2, $3)`, [pid, (await store.messageCipher(tx)).seal(store.CONNECT_FIELDS.pollOption, clean), count]);
      await this.changed(tx, tenantId, access.conversation.id, viewer, 'conversation');
      return (await this.pollViews(tx, viewer, access.conversation.id, pid))[0];
    });
  }

  /** Khoá bình chọn: người tạo hoặc trưởng/phó nhóm. */
  async closePoll(tenantId: string, viewer: Viewer, id: unknown, pollId: unknown): Promise<ChatPollView> {
    const { access, admin } = await this.group(tenantId, viewer, id, true);
    const pid = requireUuid(pollId, 'Mã bình chọn');
    return this.databases.transaction(tenantId, async (tx) => {
      const poll = (await tx.query<{ created_by: string }>(`SELECT created_by FROM connect_schema.polls WHERE id = $1 AND conversation_id = $2 FOR UPDATE`, [pid, access.conversation.id])).rows[0];
      if (!poll) throw new NotFoundException('Không tìm thấy bình chọn.');
      if (poll.created_by !== viewer.id && !admin) throw new ForbiddenException('Chỉ người tạo hoặc trưởng/phó nhóm được khoá bình chọn.');
      await tx.query(`UPDATE connect_schema.polls SET closed_at = coalesce(closed_at, now()) WHERE id = $1`, [pid]);
      await this.changed(tx, tenantId, access.conversation.id, viewer, 'conversation');
      return (await this.pollViews(tx, viewer, access.conversation.id, pid))[0];
    });
  }

  /** Tên người trong nhóm cho giao diện (chỉ trong nhóm người xem là thành viên). */
  async memberNames(tenantId: string, viewer: Viewer, id: unknown): Promise<Record<string, string>> {
    const { access, db } = await this.group(tenantId, viewer, id);
    const members = await store.activeParticipants(db, access.conversation.id);
    const customers = members.filter((m) => m.participant_type === 'customer').map((m) => m.participant_id);
    return Object.fromEntries(await this.aliased(db, viewer, await this.names(db, members), customers));
  }
}
