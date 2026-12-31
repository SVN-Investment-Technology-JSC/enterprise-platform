import { randomUUID } from 'node:crypto';
import {
  buildChatReplyPreview,
  CHAT_EDIT_WINDOW_MINUTES,
  CHAT_MAX_FORWARD_TARGETS,
  CHAT_MAX_PINS,
  CHAT_MENTION_ALL_ID,
  CHAT_MENTION_ALL_PATTERN,
  CHAT_REACTIONS,
  CHAT_SEARCH_MAX_LENGTH,
  CHAT_SEARCH_PAGE_SIZE,
  DEFAULT_CHAT_GROUP_SETTINGS,
  isChatGroupAdmin,
  isChatStickerId,
  isChatReaction,
  type ChatMemberRole,
  type ChatSharedItem,
  type ChatSharedKind,
  type ChatSharedPage,
  CHAT_SHARED_PAGE_SIZE,
  type ChatMemberView,
  type ChatMessagePreview,
  type ChatPinnedMessageView,
  type ChatReaction,
  type SendChatMessageRequest,
} from '@enterprise-platform/contracts-chat';
import {
  CONNECT_ALIAS_MAX_LENGTH,
  CONNECT_AUTO_DELETED_TEXT,
  autoDeleteExpiry,
  cleanMessageText,
  recallWindowText,
  withinRecallWindow,
  type ConnectConversationView,
  type ConnectMessagePage,
  type ConnectMessageView,
  type ConnectPerson,
  type UpdateConnectConversationRequest,
} from '@enterprise-platform/contracts-connect';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { Actor, ConnectDatabases } from './connect-deps.js';
import { writeChanged } from './connect-events.js';
import { connectStorageName, type ConnectStorage } from './connect-files.js';
import { ConnectMessaging, isUuid, requireUuid } from './connect-messaging.js';
import * as store from './connect-store.js';
import { ActionLimiter } from './connect-action-limiter.js';
import { ConnectGroups } from './connect-groups.js';
import { cardsOfMessages, publicCard, type StoredErpCard } from './connect-crm-store.js';
import { ConnectScope, type ScopeActor } from './connect-scope.js';
import { ConnectPrivacy, liveMessageSql } from './connect-privacy.js';
import { MessageActionsSchema, notHiddenSql, readMessageSettings, savedMessageIds } from './connect-message-actions.store.js';
import type { StoredLocation } from '@enterprise-platform/platform-chat/location';
import { blindSearchCondition, collectSearchMatches, containsFolded, foldSearchText } from '@enterprise-platform/platform-chat/message-crypto';
import { foldSql } from './connect-fold-sql.js';
import { ConnectReminders } from './connect-reminders.js';
import { ConnectLocations, connectLocationView, insertFirstPoint, pointsReady, prepareConnectLocation, type StoredConnectLocation } from './connect-location.js';

/** Người đang thao tác: nhân viên (đã kiểm quyền xem hộp thư ở tầng gọi) hoặc khách (đã xác thực thẻ khách). */
export interface Viewer {
  readonly type: 'staff' | 'customer';
  readonly id: string;
  readonly name: string;
  /** Nhân viên có `connect.group.manage`: quản lý được mọi nhóm kể cả khi không là thành viên. */
  readonly groupAdmin?: boolean;
  /** Quyền xem khách của nhân viên (thiếu = không có quyền đặc biệt nào, chỉ khách của mình / được giao). */
  readonly scope?: ScopeActor;
  /** Nhân viên có `connect.message.recall_late`: thu hồi tin của mình kể cả khi quá thời hạn thu hồi của công ty. */
  readonly recallLate?: boolean;
}

export interface Access {
  readonly conversation: store.ConversationRow;
  readonly role: ChatMemberRole | null;
  /** Được quản lý nhóm (trưởng/phó nhóm hoặc nhân viên quản lý nhóm). Luôn false ở hội thoại riêng. */
  readonly admin: boolean;
  readonly member: boolean;
}

const MAX_BODY = 5000;
const PAGE = 30;
const MAX_PAGE = 100;
const LIKE_ESCAPE = /[\\%_]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** Nhóm đã giải tán: còn đọc lại lịch sử, mọi thao tác ghi (gửi, sửa, thu hồi, cảm xúc, ghim, thêm người, đổi thiết lập...) đều bị chặn với câu này. */
export const DISSOLVED_MESSAGE = 'Nhóm đã giải tán: chỉ xem lại được lịch sử, không gửi tin hay thay đổi gì được nữa.';

/** Tên gợi nhớ (như chat nội bộ): gọn khoảng trắng; null/rỗng là xoá; quá dài hay có ký tự điều khiển là 400. */
export function cleanConnectAlias(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new BadRequestException('Tên gợi nhớ không hợp lệ.');
  const alias = value.replace(/\s+/g, ' ').trim();
  if (!alias) return null;
  if (CONTROL_CHARS.test(alias)) throw new BadRequestException('Tên gợi nhớ không hợp lệ.');
  if (alias.length > CONNECT_ALIAS_MAX_LENGTH) throw new BadRequestException(`Tên gợi nhớ tối đa ${CONNECT_ALIAS_MAX_LENGTH} ký tự.`);
  return alias;
}

/** Người nhận "đang gõ" khi NHÂN VIÊN gõ (realtime-api hỏi bằng cookie của chính nhân viên). */
export interface StaffTypingAudience {
  readonly customers: readonly string[];
  readonly staffUserIds: readonly string[];
  readonly name: string;
  /** Khách đã được biết nhân viên này chưa (người phụ trách / đã nhắn trong hội thoại 1-1 / thành viên nhóm): chưa thì khách chỉ thấy "đang soạn tin", không thấy tên, mã. */
  readonly visibleToCustomers: boolean;
}

export const asActor = (viewer: Viewer): Actor => ({ type: viewer.type, id: viewer.id, name: viewer.name });

/**
 * Lõi chat của Connect, MIRROR chat nội bộ: cùng hình dạng `ChatConversationView` / `ChatMessageView` để giao diện chat sẵn có (bubble, composer, đã xem...) và
 * mobile tái dùng. Khác chat nội bộ ở chỗ người trong hội thoại là (loại, id) chứ không phải người dùng ERP, và danh bạ chỉ gồm người của chính hội thoại.
 * Mọi hàm kiểm quyền vào hội thoại TRƯỚC khi chạm dữ liệu: khách chỉ vào hội thoại mình là thành viên (404 nếu không), nhân viên theo luật hộp thư.
 */
export class ConnectChat {
  /** Phạm vi xem khách của nhân viên: mọi đường vào hội thoại riêng với khách của nhân viên đều qua đây. */
  readonly scope: ConnectScope;
  /** Quản lý nhóm nâng cao (trưởng/phó, thiết lập, duyệt vào nhóm, ghi chú, bình chọn, ảnh nhóm). */
  readonly groups: ConnectGroups;
  /** Quyền riêng tư của khách (đã xem, đang nhập, lưu lịch sử, tự xoá) và tin tự xoá: `connect-privacy.ts`. */
  readonly privacy: ConnectPrivacy;
  /** Chia sẻ vị trí trực tiếp: cập nhật, dừng, hành trình (`connect-location.ts`, migration core 0088). */
  readonly locations: ConnectLocations;
  /** Nhắc hẹn trong hội thoại (`connect-reminders.ts`, migration core 0087). */
  readonly reminders: ConnectReminders;
  /** Bảng của thao tác tin nhắn (0074: lưu tin, xoá với tôi, mẫu trả lời nhanh) đã có chưa, theo tenant. */
  readonly actionsSchema = new MessageActionsSchema();
  /** Thẻ ERP vừa được dựng vào DTO (W4 làm mới thẻ cũ ở nền khi có người mở hội thoại); vắng = không làm mới. */
  cardObserver: ((tenantId: string, rows: ReadonlyArray<{ id: string; erp_card: StoredErpCard }>) => void) | null = null;

  constructor(
    private readonly databases: ConnectDatabases,
    readonly messaging: ConnectMessaging,
    private readonly storage: ConnectStorage & { copyObject?(input: { from: string; to: string }): Promise<void> },
    private readonly tenantName: (tenantId: string) => Promise<string>,
    /** Giới hạn tốc độ thao tác của KHÁCH (tin, cảm xúc, chỉnh sửa nhóm); vắng = không giới hạn (test). */
    readonly limiter: ActionLimiter | null = null,
  ) {
    this.scope = new ConnectScope(databases);
    this.groups = new ConnectGroups(databases, this, storage);
    this.privacy = new ConnectPrivacy(databases);
    this.locations = new ConnectLocations(databases, this);
    this.reminders = new ConnectReminders(databases, this);
  }

  /** Tên doanh nghiệp (cho lời mời soạn sẵn ở giao diện nhân viên). */
  tenantDisplayName(tenantId: string): Promise<string> {
    return this.tenantName(tenantId);
  }

  /* ------------------------------- Quyền vào hội thoại ------------------------------- */

  async access(tenantId: string, viewer: Viewer, conversationId: unknown, db?: store.Db): Promise<Access> {
    const id = requireUuid(conversationId, 'Mã hội thoại');
    const pool = db ?? (await this.databases.pool(tenantId));
    const conversation = await store.conversationById(pool, id);
    // Nhóm đã giải tán vẫn vào được để đọc lịch sử; đường ghi chặn bằng `assertActive`.
    if (!conversation) throw new NotFoundException('Không tìm thấy hội thoại.');
    const participants = await store.activeParticipants(pool, id);
    const mine = participants.find((m) => m.participant_type === viewer.type && m.participant_id === viewer.id);
    if (viewer.type === 'customer') {
      if (!mine) throw new NotFoundException('Không tìm thấy hội thoại.');
      // Khách được trưởng nhóm bổ nhiệm làm phó nhóm thì quản lý nhóm được như phó nhóm nhân viên.
      return { conversation, role: conversation.kind === 'group' ? mine.role : null, admin: conversation.kind === 'group' && isChatGroupAdmin(mine.role), member: true };
    }
    if (conversation.kind === 'group') {
      // Nhóm khách chỉ thành viên thấy; quyền quản lý nhóm không mở được nhóm mình không tham gia.
      if (!mine) throw new NotFoundException('Không tìm thấy hội thoại.');
      const role = mine?.role ?? null;
      return { conversation, role, admin: isChatGroupAdmin(role) || Boolean(viewer.groupAdmin), member: Boolean(mine) };
    }
    if (conversation.peer_staff_id) {
      // Hội thoại 1-1 RIÊNG của một nhân viên với khách: chỉ nhân viên đó.
      if (conversation.peer_staff_id !== viewer.id) throw new NotFoundException('Không tìm thấy hội thoại.');
      return { conversation, role: null, admin: false, member: true };
    }
    if (conversation.customer_id) {
      const ctx = await this.scope.context(tenantId, viewer.scope ?? { userId: viewer.id, viewAll: false, inboxShared: false, messageAny: false });
      if (!(await this.scope.canSee(pool, ctx, conversation.customer_id))) throw new NotFoundException('Không tìm thấy hội thoại.');
    }
    return { conversation, role: null, admin: false, member: true };
  }

  private settings(conversation: store.ConversationRow) {
    return { ...DEFAULT_CHAT_GROUP_SETTINGS, ...(conversation.group_settings as object) };
  }

  /** Mọi thao tác GHI vào hội thoại: nhóm đã giải tán thì 403 (đọc lịch sử, tuỳ chọn riêng của mình, đánh dấu đã đọc, rời nhóm vẫn được). */
  assertActive(access: Pick<Access, 'conversation'>): void {
    if (access.conversation.dissolved_at) throw new ForbiddenException(DISSOLVED_MESSAGE);
  }

  /** Được gửi tin: nhóm tắt `membersPost` thì chỉ trưởng/phó nhóm (và nhân viên quản lý nhóm) gửi. */
  private assertCanPost(access: Access): void {
    this.assertActive(access);
    if (access.conversation.kind === 'group' && !this.settings(access.conversation).membersPost && !access.admin) throw new ForbiddenException('Nhóm đang tắt quyền gửi tin của thành viên.');
  }

  /* ----------------------------------- Dựng DTO ----------------------------------- */

  private async peopleOf(db: store.Db, viewer: Viewer, participants: Awaited<ReturnType<typeof store.activeParticipants>>, extra: Array<{ type: 'staff' | 'customer'; id: string; name: string }> = []): Promise<ConnectPerson[]> {
    const names = await store.staffNames(db, participants.filter((m) => m.participant_type === 'staff').map((m) => m.participant_id));
    const people = new Map<string, ConnectPerson>();
    for (const m of participants) {
      people.set(m.participant_id, { id: m.participant_id, type: m.participant_type, displayName: m.participant_type === 'staff' ? (names.get(m.participant_id) ?? 'Nhân viên') : (m.display_name ?? 'Khách') });
    }
    // Người đã rời nhóm vẫn còn tin cũ: tên lấy từ tên chụp lúc gửi.
    for (const e of extra) if (e.id && !people.has(e.id)) people.set(e.id, { id: e.id, type: e.type, displayName: e.name || (e.type === 'staff' ? 'Nhân viên' : 'Khách') });
    // Nhân viên xem: khách mình đã đặt tên gợi nhớ thì hiện tên gợi nhớ (chỉ mình thấy).
    return store.applyStaffAliases(db, viewer, [...people.values()]);
  }

  /** Dựng danh sách `ConnectConversationView` cho nhiều hội thoại của một người xem (gom truy vấn, không N+1 theo số tin). */
  async conversationViews(tenantId: string, viewer: Viewer, ids: readonly string[]): Promise<ConnectConversationView[]> {
    if (ids.length === 0) return [];
    const db = await this.databases.pool(tenantId);
    // Nhóm đã giải tán vẫn hiện (kèm `dissolvedAt`) để người trong nhóm đọc lại lịch sử; ai không muốn thấy thì xoá hội thoại phía mình hoặc rời nhóm.
    const rows = (await db.query<store.ConversationRow>(`SELECT ${store.CONVERSATION_COLUMNS_PUBLIC} FROM connect_schema.conversations c WHERE c.id = ANY($1::uuid[])`, [ids])).rows;
    const byId = new Map(rows.map((row) => [row.id, row]));
    // Quyền riêng tư: tin quá hạn tự xoá không tính chưa đọc (hai phía), khách không thấy tin cũ hơn mốc "Lưu lịch sử chat" của mình.
    const columns = await this.privacy.columns(tenantId, db);
    const cutoff = await this.privacy.cutoffFor(tenantId, db, viewer);
    const live = liveMessageSql('m', columns);
    const prefs = new Map((await db.query<PrefRow>(`SELECT * FROM connect_schema.conversation_prefs WHERE participant_type = $1 AND participant_id = $2 AND conversation_id = ANY($3::uuid[])`, [viewer.type, viewer.id, ids])).rows.map((r) => [r.conversation_id, r]));
    // Tin người xem đã "Xoá với tôi" không tính chưa đọc và không làm tin cuối của danh sách (0074).
    const notHidden = notHiddenSql(await this.actionsSchema.ready(tenantId, db), 'm', '$1', '$2');
    const unread = new Map(
      (
        await db.query<{ conversation_id: string; unread: number; mentions: number }>(
          `SELECT m.conversation_id, count(*)::int AS unread, count(*) FILTER (WHERE $2::uuid = ANY(m.mentions) OR $4::uuid = ANY(m.mentions))::int AS mentions
             FROM connect_schema.messages m JOIN connect_schema.conversations c ON c.id = m.conversation_id
             LEFT JOIN connect_schema.reads r ON r.conversation_id = m.conversation_id AND r.participant_type = $1 AND r.participant_id = $2
             LEFT JOIN connect_schema.conversation_prefs p ON p.conversation_id = m.conversation_id AND p.participant_type = $1 AND p.participant_id = $2
            WHERE m.conversation_id = ANY($3::uuid[]) AND m.deleted_at IS NULL AND m.kind IN ('text', 'erp_card') AND NOT (m.sender_type = $1 AND m.sender_id = $2)
              AND ($1 = 'customer' OR c.kind = 'group' OR m.sender_type = 'customer')
              AND m.seq > greatest(coalesce(r.last_read_seq, 0), coalesce(p.cleared_seq, 0))${notHidden}
              AND ${live} AND ($5::timestamptz IS NULL OR m.created_at >= $5)
            GROUP BY m.conversation_id`,
          [viewer.type, viewer.id, ids, CHAT_MENTION_ALL_ID, cutoff],
        )
      ).rows.map((r) => [r.conversation_id, r]),
    );
    const lastRows = (
        await db.query<store.MessageRow & { attachment_count: number; has_image: boolean; expires_at: Date | null }>(
          `SELECT DISTINCT ON (m.conversation_id) ${store.MESSAGE_COLUMNS_PREFIXED('m')}, ${columns.expires ? 'm.expires_at' : 'NULL::timestamptz AS expires_at'},
                  (SELECT count(*)::int FROM connect_schema.attachments a WHERE a.message_id = m.id AND a.completed) AS attachment_count,
                  EXISTS (SELECT 1 FROM connect_schema.attachments a WHERE a.message_id = m.id AND a.completed AND a.is_image) AS has_image
             FROM connect_schema.messages m LEFT JOIN connect_schema.conversation_prefs p ON p.conversation_id = m.conversation_id AND p.participant_type = $1 AND p.participant_id = $2
            WHERE m.conversation_id = ANY($3::uuid[]) AND m.seq > coalesce(p.cleared_seq, 0)${notHidden}
              AND ${viewer.type === 'customer' ? live : 'true'} AND ($4::timestamptz IS NULL OR m.created_at >= $4)
            ORDER BY m.conversation_id, m.seq DESC`,
          [viewer.type, viewer.id, ids, cutoff],
        )
      ).rows;
    const last = new Map((await store.openMessageRows(db, lastRows)).map((r) => [r.conversation_id, r]));
    const allParticipants = (
      await db.query<{ conversation_id: string; participant_type: 'staff' | 'customer'; participant_id: string; role: ChatMemberRole; display_name: string | null }>(
        `SELECT p.conversation_id, p.participant_type, p.participant_id, p.role, a.display_name
           FROM connect_schema.participants p LEFT JOIN connect_schema.customer_accounts a ON p.participant_type = 'customer' AND a.id = p.participant_id
          WHERE p.conversation_id = ANY($1::uuid[]) AND p.left_at IS NULL ORDER BY p.joined_at`,
        [ids],
      )
    ).rows;
    // Khách không biết ai được mời/được giao vào hội thoại riêng: chỉ thấy nhân viên ĐÃ nhắn trong hội thoại đó.
    const posters = viewer.type === 'customer' ? await this.staffPosters(db, ids) : null;
    const staffIds = [...allParticipants.filter((p) => p.participant_type === 'staff').map((p) => p.participant_id), ...rows.flatMap((r) => [r.assigned_user_id ?? '', r.peer_staff_id ?? ''])];
    const names = await store.staffNames(db, staffIds);
    // Nhân viên xem: tên gợi nhớ riêng của mình cho các khách (như Zalo).
    const aliases = viewer.type === 'staff' ? await store.staffCustomerAliases(db, viewer.id, allParticipants.filter((p) => p.participant_type === 'customer').map((p) => p.participant_id)) : new Map<string, string>();
    const tenantName = await this.tenantName(tenantId);
    const out: ConnectConversationView[] = [];
    for (const id of ids) {
      const row = byId.get(id);
      if (!row) continue;
      // Hội thoại riêng: khách thấy NGƯỜI PHỤ TRÁCH (đứng đầu, kể cả khi chưa nhắn) + nhân viên đã nhắn; người được mời/giao khác vẫn ẩn.
      const owner = row.kind === 'direct' ? (row.peer_staff_id ?? row.assigned_user_id ?? null) : null;
      const people = allParticipants.filter((p) => p.conversation_id === id && !(posters && row.kind === 'direct' && p.participant_type === 'staff' && p.participant_id !== owner && !posters.has(`${id}:${p.participant_id}`)));
      if (posters && owner) {
        const at = people.findIndex((p) => p.participant_type === 'staff' && p.participant_id === owner);
        const ownerRow = at >= 0 ? people.splice(at, 1)[0] : { conversation_id: id, participant_type: 'staff' as const, participant_id: owner, role: 'member' as ChatMemberRole, display_name: null };
        people.unshift(ownerRow);
      }
      const ownerName = owner ? (names.get(owner) ?? null) : null;
      const pref = prefs.get(id);
      const mineRole = people.find((p) => p.participant_type === viewer.type && p.participant_id === viewer.id)?.role ?? null;
      const count = unread.get(id);
      const lastRow = last.get(id);
      const peerName = row.kind === 'direct' ? ((await db.query<{ display_name: string }>(`SELECT display_name FROM connect_schema.customer_accounts WHERE id = $1`, [row.customer_id])).rows[0]?.display_name ?? 'Khách') : null;
      const mutedActive = Boolean(pref?.muted) && (!pref?.muted_until || new Date(pref.muted_until).getTime() > Date.now());
      out.push({
        id, kind: row.kind, title: row.kind === 'group' ? (row.title ?? 'Nhóm') : viewer.type === 'customer' ? (ownerName ?? tenantName) : (peerName ?? 'Khách'),
        peerUserId: row.kind === 'direct' && viewer.type === 'staff' ? row.customer_id : null,
        memberIds: people.map((p) => p.participant_id), memberCount: people.length, myRole: row.kind === 'group' ? mineRole : null,
        muted: mutedActive, mutedUntil: mutedActive ? store.iso(pref?.muted_until) : null, pinnedAt: store.iso(pref?.pinned_at), markedUnread: Boolean(pref?.marked_unread),
        unreadCount: count?.unread ?? 0, unreadMentionCount: count?.mentions ?? 0,
        lastMessage: lastRow ? this.preview(viewer, lastRow) : null,
        lastMessageAt: store.iso(lastRow?.created_at ?? row.last_message_at), createdAt: store.iso(row.created_at) as string, avatarVersion: row.avatar_version,
        canManage: row.kind === 'group' ? isChatGroupAdmin(mineRole) || Boolean(viewer.groupAdmin && viewer.type === 'staff') : false,
        groupSettings: { ...DEFAULT_CHAT_GROUP_SETTINGS, ...(row.group_settings as object) },
        people: people.map((p) => ({ id: p.participant_id, type: p.participant_type, displayName: p.participant_type === 'staff' ? (names.get(p.participant_id) ?? 'Nhân viên') : (aliases.get(p.participant_id) ?? p.display_name ?? 'Khách') })),
        // Tên gợi nhớ của CHÍNH người xem (mỗi người một dòng `conversation_prefs`), chỉ hội thoại 1-1.
        alias: row.kind === 'direct' ? (pref?.alias ?? null) : null,
        dissolvedAt: store.iso(row.dissolved_at),
        isMainChannel: row.kind === 'direct' && !row.peer_staff_id,
        ...(viewer.type === 'staff' ? { hiddenAt: store.iso(pref?.hidden_at) } : {}),
      } as ConnectConversationView);
    }
    // Hội thoại bị ẩn chỉ hiện lại khi có tin mới hơn lúc ẩn (như chat nội bộ).
    return out.filter((view) => {
      const hiddenAt = prefs.get(view.id)?.hidden_at;
      return !hiddenAt || (view.lastMessageAt !== null && new Date(view.lastMessageAt) > new Date(hiddenAt));
    });
  }

  /**
   * Ảnh đại diện của NHÂN VIÊN cho người xem hội thoại (khách thấy tên và ảnh nhân viên đang chat). Khách chỉ lấy được ảnh của nhân viên ĐÃ nhắn trong hội thoại
   * của mình (hội thoại riêng) hoặc thành viên nhóm mình đang ở; người khác trả 404 như không có ảnh. URL ký ngắn hạn, mở inline.
   */
  async staffAvatarUrl(tenantId: string, viewer: Viewer, conversationId: unknown, staffId: unknown): Promise<{ url: string; version: number }> {
    const access = await this.access(tenantId, viewer, conversationId);
    const uid = requireUuid(staffId, 'Mã nhân viên');
    const db = await this.databases.pool(tenantId);
    const visible = access.conversation.kind === 'group'
      ? (await store.activeParticipants(db, access.conversation.id)).some((m) => m.participant_type === 'staff' && m.participant_id === uid)
      : (access.conversation.peer_staff_id ?? access.conversation.assigned_user_id) === uid || (await this.staffPosters(db, [access.conversation.id])).has(`${access.conversation.id}:${uid}`);
    if (!visible) throw new NotFoundException('Không có ảnh.');
    const row = (await db.query<{ avatar_key: string | null; avatar_content_type: string | null; avatar_version: number | null }>(
      `SELECT avatar_key, avatar_content_type, avatar_version FROM core_schema.user_profiles WHERE user_id = $1`,
      [uid],
    ).catch(() => ({ rows: [] }))).rows[0];
    if (!row?.avatar_key) throw new NotFoundException('Không có ảnh.');
    const url = await this.storage.createDownloadUrl(row.avatar_key, 600, { inline: true, contentType: row.avatar_content_type ?? 'image/jpeg', fileName: 'avatar' });
    return { url, version: Number(row.avatar_version ?? 0) };
  }

  /** Cặp `conversationId:staffId` của nhân viên đã gửi ít nhất một tin trong hội thoại. */
  private async staffPosters(db: store.Db, conversationIds: readonly string[]): Promise<Set<string>> {
    const result = await db.query<{ conversation_id: string; sender_id: string }>(
      `SELECT DISTINCT conversation_id, sender_id FROM connect_schema.messages WHERE conversation_id = ANY($1::uuid[]) AND sender_type = 'staff' AND sender_id IS NOT NULL`,
      [conversationIds],
    );
    return new Set(result.rows.map((row) => `${row.conversation_id}:${row.sender_id}`));
  }

  private preview(viewer: Viewer, row: store.MessageRow & { attachment_count?: number; has_image?: boolean; expires_at?: Date | null }): ChatMessagePreview {
    const deleted = row.deleted_at !== null;
    // Tin quá hạn tự xoá (chỉ nhân viên còn thấy dòng): xem trước là "Tin đã tự xoá", không lộ nội dung hay tệp.
    const gone = !deleted && Boolean(row.expires_at) && new Date(row.expires_at as Date).getTime() <= Date.now();
    return {
      // `erp_card` đi trên dây như kiểu tin riêng (kiểu chung của chat chưa có giá trị này; xem `isErpCardMessage`); xem trước là chữ dự phòng "[Đơn hàng] DH…".
      id: row.id, senderId: row.sender_id ?? CHAT_MENTION_ALL_ID, kind: row.kind as ChatMessagePreview['kind'], excerpt: deleted ? '' : gone ? CONNECT_AUTO_DELETED_TEXT : row.body.replace(/\s+/g, ' ').slice(0, 120),
      attachmentCount: deleted || gone ? 0 : (row.attachment_count ?? 0), hasImage: deleted || gone ? false : Boolean(row.has_image), isDeleted: deleted,
      systemEvent: (row.system_event as ChatMessagePreview['systemEvent']) ?? null, createdAt: store.iso(row.created_at) as string,
      mentionsMe: row.mentions.includes(viewer.id) || row.mentions.includes(CHAT_MENTION_ALL_ID),
    };
  }

  async messageViews(tenantId: string, viewer: Viewer, input: readonly store.MessageRow[]): Promise<ConnectMessageView[]> {
    if (input.length === 0) return [];
    const db = await this.databases.pool(tenantId);
    // Nơi gọi thường đã giải mã; giải lại ở đây (bản rõ đi qua nguyên vẹn) để không đường nào trả bản mã ra API.
    const rows = await store.openMessageRows(db, input);
    const ids = rows.map((r) => r.id);
    const reactions = (await db.query<{ message_id: string; participant_id: string; reaction: ChatReaction }>(`SELECT message_id, participant_id, reaction FROM connect_schema.message_reactions WHERE message_id = ANY($1::uuid[]) ORDER BY created_at`, [ids])).rows;
    const replyIds = [...new Set(rows.map((r) => r.reply_to_id).filter((id): id is string => Boolean(id)))];
    const replies = new Map(
      replyIds.length === 0
        ? []
        : (await store.openMessageRows(db, (await db.query<store.MessageRow>(`SELECT ${store.MESSAGE_COLUMNS_PREFIXED('m')} FROM connect_schema.messages m WHERE m.id = ANY($1::uuid[])`, [replyIds])).rows)).map((r) => [r.id, r]),
    );
    // Tệp của các tin và của tin gốc được trả lời (một lượt): trích dẫn có ảnh thu nhỏ đúng ảnh được trả lời ("Ảnh 3/6").
    const attachments = await store.attachmentsOfMessages(db, [...new Set([...ids, ...[...replies.values()].filter((r) => r.deleted_at === null).map((r) => r.id)])]);
    const pickedFiles = replyIds.length === 0 ? new Map<string, string>() : await store.replyAttachmentIds(db, rows.filter((r) => r.reply_to_id).map((r) => r.id));
    // Tin tự xoá: hạn của các tin (và tin gốc được trả lời); quá hạn thì thành "Tin đã tự xoá" (nội dung, tệp, cảm xúc bỏ hết), trích dẫn coi như đã thu hồi.
    const expiries = await this.privacy.expiries(tenantId, db, [...ids, ...replyIds]);
    const now = Date.now();
    const gone = (id: string) => (expiries.get(id)?.getTime() ?? Number.POSITIVE_INFINITY) <= now;
    // "⭐ Lưu tin nhắn" của CHÍNH người xem (0074); DB chưa có bảng thì không có dấu lưu.
    const saved = await savedMessageIds(db, await this.actionsSchema.ready(tenantId, db), viewer, ids);
    // Tin bị quản trị gỡ (kiểm duyệt, migration core 0085): chỉ hỏi cho tin đã xoá; DB chưa có cột thì không có.
    const moderated = await store.moderatedMessageIds(db, rows.filter((r) => r.deleted_at !== null).map((r) => r.id));
    // Thẻ nghiệp vụ ERP (0071): đọc riêng chỉ khi có tin thẻ; ngữ cảnh nội bộ của thẻ (`_ctx`) không bao giờ ra DTO.
    const cardIds = rows.filter((r) => r.kind === 'erp_card').map((r) => r.id);
    const cards = cardIds.length > 0 ? await cardsOfMessages(db, cardIds) : new Map<string, StoredErpCard>();
    if (cards.size > 0 && this.cardObserver) this.cardObserver(tenantId, [...cards].map(([id, card]) => ({ id, erp_card: card })));
    return rows.map((row) => {
      const expiresAt = expiries.get(row.id);
      if (expiresAt && gone(row.id) && row.deleted_at === null) return this.autoDeletedView(row, expiresAt);
      const deleted = row.deleted_at !== null;
      const reply = row.reply_to_id ? replies.get(row.reply_to_id) : undefined;
      const byReaction = new Map<ChatReaction, string[]>();
      for (const r of reactions.filter((x) => x.message_id === row.id)) byReaction.set(r.reaction, [...(byReaction.get(r.reaction) ?? []), r.participant_id]);
      return {
        id: row.id, conversationId: row.conversation_id, senderId: row.sender_id ?? CHAT_MENTION_ALL_ID, kind: row.kind as ConnectMessageView['kind'], body: deleted ? '' : row.body, mentions: deleted ? [] : row.mentions,
        replyTo: reply
          ? buildChatReplyPreview(
              { id: reply.id, senderId: reply.sender_id ?? CHAT_MENTION_ALL_ID, body: reply.body, isDeleted: reply.deleted_at !== null || gone(reply.id), attachments: gone(reply.id) ? [] : (attachments.get(reply.id) ?? []) },
              pickedFiles.get(row.id),
              (text) => text.replace(/\s+/g, ' ').slice(0, 120),
            )
          : null,
        attachments: deleted ? [] : (attachments.get(row.id) ?? []),
        reactions: deleted ? [] : [...byReaction.entries()].map(([reaction, userIds]) => ({ reaction, userIds })),
        ...(row.sticker_id && !deleted ? { sticker: row.sticker_id } : {}),
        ...(row.location_meta && !deleted ? { location: connectLocationView(row.location_meta, row.created_at, new Date(now)) } : {}),
        ...(row.kind === 'call' && row.call_meta ? { call: row.call_meta as unknown as NonNullable<ConnectMessageView['call']> } : {}),
        ...(row.kind === 'erp_card' && cards.has(row.id) && !deleted ? { erpCard: publicCard(cards.get(row.id)) } : {}),
        systemEvent: (row.system_event as ConnectMessageView['systemEvent']) ?? null, clientId: null, isEdited: row.edited_at !== null, isDeleted: deleted,
        createdAt: store.iso(row.created_at) as string, updatedAt: store.iso(row.updated_at) as string, senderType: row.sender_type, senderName: row.sender_name, seq: Number(row.seq),
        ...(expiresAt && !deleted ? { expiresAt: expiresAt.toISOString() } : {}),
        ...(saved.has(row.id) ? { saved: true } : {}),
        ...(deleted && moderated.has(row.id) ? { moderated: true } : {}),
      };
    });
  }

  /** DTO của tin đã quá hạn tự xoá: giữ người gửi, thời điểm, thứ tự; bỏ nội dung, tệp, cảm xúc, trích dẫn, nhắc tên (dòng vẫn giữ trong CSDL cho kiểm toán). */
  private autoDeletedView(row: store.MessageRow, expiresAt: Date): ConnectMessageView {
    return {
      id: row.id, conversationId: row.conversation_id, senderId: row.sender_id ?? CHAT_MENTION_ALL_ID, kind: 'text', body: CONNECT_AUTO_DELETED_TEXT, mentions: [], replyTo: null, attachments: [], reactions: [],
      systemEvent: null, clientId: null, isEdited: false, isDeleted: false, createdAt: store.iso(row.created_at) as string, updatedAt: store.iso(row.updated_at) as string,
      senderType: row.sender_type, senderName: row.sender_name, seq: Number(row.seq), expiresAt: expiresAt.toISOString(), autoDeleted: true,
    };
  }

  /* ----------------------------- Thông tin hội thoại: ảnh/video, tệp, liên kết ----------------------------- */

  /** Mục "Thông tin hội thoại" (cùng hình dạng chat nội bộ): ảnh/video, tệp và liên kết đã chia sẻ, mới đến cũ, bỏ qua tin đã xoá hoặc đã xoá lịch sử phía mình. */
  async shared(tenantId: string, viewer: Viewer, conversationId: string, query: { kind?: unknown; before?: unknown; limit?: unknown }): Promise<ChatSharedPage> {
    const access = await this.access(tenantId, viewer, conversationId);
    const kind: ChatSharedKind = query.kind === 'file' || query.kind === 'link' ? query.kind : 'media';
    const limit = Math.min(Math.max(Number(query.limit) || CHAT_SHARED_PAGE_SIZE, 1), 60);
    const db = await this.databases.pool(tenantId);
    const cleared = Number((await db.query<{ cleared_seq: string }>(`SELECT cleared_seq::text FROM connect_schema.conversation_prefs WHERE conversation_id = $1 AND participant_type = $2 AND participant_id = $3`, [access.conversation.id, viewer.type, viewer.id])).rows[0]?.cleared_seq ?? 0);
    const before = typeof query.before === 'string' ? query.before : null;
    // Bỏ tin quá hạn tự xoá (hai phía) và tin ngoài mốc "Lưu lịch sử chat" của khách đang xem; bỏ tin người xem đã "Xoá với tôi" (0074).
    const columns = await this.privacy.columns(tenantId, db);
    const cutoff = await this.privacy.cutoffFor(tenantId, db, viewer);
    const hidesReady = await this.actionsSchema.ready(tenantId, db);
    if (kind === 'link') {
      // Tin đã mã hoá: ứng viên theo HMAC của tiền tố "http" (URL tách thành từ "https"/"http"), rồi lọc lại bằng biểu thức cũ sau khi giải mã.
      const cipher = await store.messageCipher(db);
      const nextParam = hidesReady ? 6 : 4;
      const links = blindSearchCondition({
        cipher, field: store.CONNECT_FIELDS.body, query: 'http', accentSensitive: false,
        tokensColumn: 'm.search_tokens', bodyColumn: 'm.body', plainPredicate: `m.body ~* 'https?://'`, nextParam,
      });
      const rows = (await store.openMessageRows(db, (await db.query<{ id: string; sender_id: string | null; body: string; created_at: Date }>(
        `SELECT m.id, m.sender_id, m.body, m.created_at FROM connect_schema.messages m WHERE m.conversation_id = $1 AND m.deleted_at IS NULL AND m.seq > $2 AND ${links.sql}
            AND ${liveMessageSql('m', columns)} AND ($3::timestamptz IS NULL OR m.created_at >= $3)${notHiddenSql(hidesReady, 'm', '$4', '$5')} ORDER BY m.seq DESC LIMIT 400`,
        [access.conversation.id, cleared, cutoff, ...(hidesReady ? [viewer.type, viewer.id] : []), ...links.params],
      )).rows)).filter((row) => /https?:\/\//i.test(row.body));
      const all: ChatSharedItem[] = [];
      for (const row of rows) {
        [...new Set(row.body.match(/https?:\/\/[^\s<>"']+/gi) ?? [])].forEach((url, index) => all.push({ kind: 'link', key: `${row.id}:${index}`, messageId: row.id, senderId: row.sender_id ?? '', createdAt: store.iso(row.created_at) as string, attachment: null, url, isVideo: false }));
      }
      const start = before ? all.findIndex((item) => item.key === before) + 1 : 0;
      const items = all.slice(start, start + limit);
      return { items, hasMore: start + limit < all.length, nextBefore: start + limit < all.length ? items[items.length - 1]?.key ?? null : null };
    }
    const mediaSql = `(a.is_image OR a.content_type LIKE 'video/%')`;
    const rows = (await db.query<{ id: string; message_id: string; seq: string; sender_id: string | null; created_at: Date; file_name: string; content_type: string; size_bytes: string; is_image: boolean }>(
      `SELECT a.id, a.message_id, m.seq::text AS seq, m.sender_id, m.created_at, a.file_name, a.content_type, a.size_bytes::text, a.is_image
         FROM connect_schema.attachments a JOIN connect_schema.messages m ON m.id = a.message_id
        WHERE a.conversation_id = $1 AND a.completed AND m.deleted_at IS NULL AND m.seq > $2 AND ${kind === 'media' ? mediaSql : `NOT ${mediaSql}`}
          AND ${liveMessageSql('m', columns)} AND ($5::timestamptz IS NULL OR m.created_at >= $5)
          AND ($3::uuid IS NULL OR (m.seq, a.id) < (SELECT m2.seq, a2.id FROM connect_schema.attachments a2 JOIN connect_schema.messages m2 ON m2.id = a2.message_id WHERE a2.id = $3::uuid))${notHiddenSql(hidesReady, 'm', '$6', '$7')}
        ORDER BY m.seq DESC, a.id DESC LIMIT $4`,
      [access.conversation.id, cleared, before && isUuid(before) ? before : null, limit + 1, cutoff, ...(hidesReady ? [viewer.type, viewer.id] : [])],
    )).rows;
    const page = await store.openAttachmentRows(db, rows.slice(0, limit));
    return {
      items: page.map((row) => ({
        kind, key: row.id, messageId: row.message_id, senderId: row.sender_id ?? '', createdAt: store.iso(row.created_at) as string,
        attachment: { id: row.id, fileName: row.file_name, contentType: row.content_type, sizeBytes: Number(row.size_bytes), isImage: row.is_image }, url: null, isVideo: row.content_type.startsWith('video/'),
      })),
      hasMore: rows.length > limit,
      nextBefore: rows.length > limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /* ----------------------------------- Danh sách, tin ----------------------------------- */

  async list(tenantId: string, viewer: Viewer, ids: readonly string[]): Promise<{ items: ConnectConversationView[]; unreadTotal: number }> {
    const items = await this.conversationViews(tenantId, viewer, ids);
    // Máy này đã tải danh sách tức là đã NHẬN tin mới của các hội thoại: ghi "đã nhận" (khác "đã xem") để bên kia thấy dấu đã nhận.
    if (items.length > 0) {
      const db = await this.databases.pool(tenantId);
      await db.query(
        `INSERT INTO connect_schema.reads (conversation_id, participant_type, participant_id, last_read_seq, last_delivered_seq, delivered_at)
         SELECT c.id, $2, $3, 0, coalesce((SELECT max(seq) FROM connect_schema.messages m WHERE m.conversation_id = c.id), 0), now() FROM connect_schema.conversations c WHERE c.id = ANY($1::uuid[])
         ON CONFLICT (conversation_id, participant_type, participant_id) DO UPDATE SET last_delivered_seq = GREATEST(connect_schema.reads.last_delivered_seq, EXCLUDED.last_delivered_seq), delivered_at = now()`,
        [items.map((item) => item.id), viewer.type, viewer.id],
      ).catch(() => undefined);
    }
    const ordered = [...items].sort((a, b) => (b.pinnedAt ? 1 : 0) - (a.pinnedAt ? 1 : 0) || (b.pinnedAt ?? '').localeCompare(a.pinnedAt ?? '') || (b.lastMessageAt ?? b.createdAt).localeCompare(a.lastMessageAt ?? a.createdAt));
    return { items: ordered, unreadTotal: ordered.filter((i) => !i.muted).reduce((n, i) => n + i.unreadCount, 0) };
  }

  async page(tenantId: string, viewer: Viewer, conversationId: string, query: { before?: unknown; limit?: unknown }): Promise<ConnectMessagePage> {
    const access = await this.access(tenantId, viewer, conversationId);
    const db = await this.databases.pool(tenantId);
    const pref = (await db.query<PrefRow>(`SELECT * FROM connect_schema.conversation_prefs WHERE conversation_id = $1 AND participant_type = $2 AND participant_id = $3`, [access.conversation.id, viewer.type, viewer.id])).rows[0];
    let beforeSeq: number | undefined;
    if (typeof query.before === 'string' && isUuid(query.before)) {
      const found = await store.messageById(db, access.conversation.id, query.before);
      if (found) beforeSeq = Number(found.seq);
    }
    const limit = Math.min(Math.max(Number(query.limit) || PAGE, 1), MAX_PAGE);
    // Khách: bỏ tin ngoài mốc "Lưu lịch sử chat" và tin quá hạn tự xoá (nhân viên vẫn thấy dòng "Tin đã tự xoá"); bỏ tin người xem đã "Xoá với tôi".
    const columns = await this.privacy.columns(tenantId, db);
    const cutoff = await this.privacy.cutoffFor(tenantId, db, viewer);
    const hidesReady = await this.actionsSchema.ready(tenantId, db);
    const rows = await store.messagesPage(db, access.conversation.id, {
      limit: limit + 1, ...(beforeSeq ? { beforeSeq } : {}), afterSeq: Number(pref?.cleared_seq ?? 0), sinceAt: cutoff, liveOnly: viewer.type === 'customer' && columns.expires,
      ...(hidesReady ? { hiddenFor: { type: viewer.type, id: viewer.id } } : {}),
    });
    const hasMore = rows.length > limit;
    const window = hasMore ? rows.slice(1) : rows;
    const messages = await this.messageViews(tenantId, viewer, window);
    const [conversation] = await this.conversationViews(tenantId, viewer, [access.conversation.id]);
    const posters = viewer.type === 'customer' && access.conversation.kind === 'direct' ? await this.staffPosters(db, [access.conversation.id]) : null;
    const participants = await store.activeParticipants(db, access.conversation.id);
    const people = await this.peopleOf(db, viewer, posters ? participants.filter((m) => m.participant_type !== 'staff' || posters.has(`${access.conversation.id}:${m.participant_id}`)) : participants, window.map((m) => ({ type: m.sender_type === 'customer' ? ('customer' as const) : ('staff' as const), id: m.sender_id ?? '', name: m.sender_name })));
    const reads = (await db.query<{ participant_id: string; participant_type: string; last_read_seq: string; updated_at: Date; delivered_at: Date | null }>(`SELECT participant_id, participant_type, last_read_seq::text, updated_at, delivered_at FROM connect_schema.reads WHERE conversation_id = $1`, [access.conversation.id])).rows;
    // Khách tắt "Hiện 'Đã xem'": người khác không thấy vị trí đã đọc của khách đó (vẫn thấy "Đã nhận").
    const privacy = await this.privacy.of(tenantId, db, participants.filter((m) => m.participant_type === 'customer' && m.participant_id !== viewer.id).map((m) => m.participant_id));
    const members: ChatMemberView[] = participants.filter((m) => !(m.participant_type === viewer.type && m.participant_id === viewer.id) && !(posters && m.participant_type === 'staff' && !posters.has(`${access.conversation.id}:${m.participant_id}`))).map((m) => {
      const read = reads.find((r) => r.participant_id === m.participant_id && r.participant_type === m.participant_type);
      const hidesReads = m.participant_type === 'customer' && privacy.get(m.participant_id)?.readReceipts === false;
      return { userId: m.participant_id, role: m.role, lastReadAt: !hidesReads && read && Number(read.last_read_seq) > 0 ? store.iso(read.updated_at) : null, lastDeliveredAt: store.iso(read?.delivered_at ?? read?.updated_at) };
    });
    const pins = beforeSeq ? undefined : await this.pins(tenantId, viewer, access.conversation.id);
    return { conversation, messages, hasMore, members, people, ...(pins ? { pins } : {}) };
  }

  async pins(tenantId: string, viewer: Viewer, conversationId: string): Promise<ChatPinnedMessageView[]> {
    const db = await this.databases.pool(tenantId);
    const columns = await this.privacy.columns(tenantId, db);
    const cutoff = await this.privacy.cutoffFor(tenantId, db, viewer);
    const hidesReady = await this.actionsSchema.ready(tenantId, db);
    const rows = (await db.query<store.MessageRow & { pinned_by: string; pinned_at: Date }>(
      `SELECT ${store.MESSAGE_COLUMNS_PREFIXED('m')}, p.pinned_by, p.pinned_at FROM connect_schema.pinned_messages p JOIN connect_schema.messages m ON m.id = p.message_id
        WHERE p.conversation_id = $1 AND m.deleted_at IS NULL AND ${liveMessageSql('m', columns)} AND ($2::timestamptz IS NULL OR m.created_at >= $2)${notHiddenSql(hidesReady, 'm', '$3', '$4')} ORDER BY p.pinned_at DESC`,
      [conversationId, cutoff, ...(hidesReady ? [viewer.type, viewer.id] : [])],
    )).rows;
    const views = await this.messageViews(tenantId, viewer, rows);
    return rows.map((row, i) => ({ message: views[i], pinnedBy: row.pinned_by, pinnedAt: store.iso(row.pinned_at) as string }));
  }

  async send(tenantId: string, viewer: Viewer, conversationId: string, request: SendChatMessageRequest): Promise<{ message: ConnectMessageView; droppedMentions: string[] }> {
    const access = await this.access(tenantId, viewer, conversationId);
    this.assertCanPost(access);
    if (viewer.type === 'customer') await this.limiter?.check('message', tenantId, viewer.id);
    const db = await this.databases.pool(tenantId);
    let body = cleanMessageText(request?.body, MAX_BODY);
    // Nhãn dán và vị trí tĩnh: tin vẫn là chữ (kind 'text'), thêm id nhãn dán / toạ độ; `body` là chữ dự phòng cho bản cũ.
    let stickerId: string | null = null;
    let location: StoredConnectLocation | null = null;
    let firstPoint: StoredLocation | null = null;
    const attachmentCount = Array.isArray(request?.attachmentIds) ? request.attachmentIds.length : 0;
    if (request?.sticker !== undefined) {
      if (!isChatStickerId(request.sticker)) throw new BadRequestException('Nhãn dán không hợp lệ.');
      if (attachmentCount > 0 || request.location) throw new BadRequestException('Nhãn dán không kèm tệp hay vị trí.');
      stickerId = request.sticker;
      body = body || '[Nhãn dán]';
    }
    if (request?.location) {
      // Cùng luật với chat nội bộ: toạ độ hợp lệ, nhãn ≤ 120 ký tự; trực tiếp chỉ 15 / 60 / 480 phút, cần bảng hành trình (migration core 0088).
      const prepared = prepareConnectLocation(request.location, body, new Date());
      if (prepared.live && !(await pointsReady(db))) throw new ServiceUnavailableException('Chia sẻ vị trí trực tiếp chưa sẵn sàng cho doanh nghiệp này, vui lòng thử lại sau khi hệ thống được cập nhật.');
      location = prepared.stored;
      firstPoint = prepared.live ? prepared.stored : null;
      body = prepared.body;
    }
    const participants = await store.activeParticipants(db, access.conversation.id);
    const memberIds = new Set(participants.map((p) => p.participant_id));
    const wanted = Array.isArray(request?.mentions) ? request.mentions.filter(isUuid).map((id) => id.toLowerCase()) : [];
    const accepted: string[] = [];
    const dropped: string[] = [];
    for (const id of new Set(wanted)) {
      if (id === CHAT_MENTION_ALL_ID) {
        if (access.conversation.kind === 'group' && memberIds.size >= 2 && CHAT_MENTION_ALL_PATTERN.test(body)) accepted.push(id);
      } else if (id !== viewer.id && memberIds.has(id)) accepted.push(id);
      else dropped.push(id);
    }
    let replyToId: string | null = null;
    let replyToAttachmentId: string | null = null;
    const pickedFile = request?.replyToAttachmentId ? requireUuid(request.replyToAttachmentId, 'Ảnh được trả lời') : null;
    if (pickedFile && !request?.replyToId) throw new BadRequestException('Chọn ảnh để trả lời thì phải kèm tin chứa ảnh đó.');
    if (request?.replyToId) {
      replyToId = requireUuid(request.replyToId, 'Tin được trả lời');
      const target = await store.messageById(db, access.conversation.id, replyToId);
      if (!target) throw new BadRequestException('Tin được trả lời không còn trong hội thoại.');
      if (target.kind === 'call') throw new BadRequestException('Không trả lời thẻ cuộc gọi.');
      // Trả lời đúng một ảnh/tệp: phải là tệp của CHÍNH tin được trả lời. Tin gốc đã thu hồi (tệp đã xoá) thì bỏ qua, trích dẫn hiện "đã thu hồi".
      if (pickedFile && !target.deleted_at) {
        const file = await store.attachmentById(db, pickedFile);
        if (!file || file.message_id !== replyToId || !file.completed) throw new BadRequestException('Ảnh được trả lời không thuộc tin được trả lời.');
        replyToAttachmentId = pickedFile;
      }
    }
    const expiresAt = await this.autoDeleteFor(tenantId, db, viewer);
    const sent = await this.messaging.send(tenantId, asActor(viewer), access.conversation.id, { body, attachmentIds: request?.attachmentIds, clientMsgId: request?.clientId, replyToId, replyToAttachmentId, mentions: accepted, stickerId, location, ...(expiresAt ? { expiresAt } : {}) });
    // Điểm đầu của hành trình (gửi lại trùng `clientId` thì đã có, bỏ qua).
    if (firstPoint && !sent.duplicate) await insertFirstPoint(db, sent.row.id, firstPoint);
    const [view] = await this.messageViews(tenantId, viewer, [sent.row]);
    return { message: { ...view, clientId: typeof request?.clientId === 'string' ? request.clientId : null }, droppedMentions: dropped };
  }

  private async ownMessage(tenantId: string, viewer: Viewer, messageId: string, db: store.Db): Promise<store.MessageRow & { access: Access }> {
    const id = requireUuid(messageId, 'Mã tin');
    const row = await store.openMessageRow(db, (await db.query<store.MessageRow>(`SELECT ${store.MESSAGE_COLUMNS} FROM connect_schema.messages WHERE id = $1`, [id])).rows[0]);
    if (!row) throw new NotFoundException('Không tìm thấy tin nhắn.');
    const access = await this.access(tenantId, viewer, row.conversation_id, db);
    // Tin đã tự xoá: không sửa, thu hồi, thả cảm xúc, ghim hay chuyển tiếp được nữa (khách không thấy tin; nhân viên chỉ thấy dòng giữ chỗ).
    if (await this.privacy.expired(tenantId, db, row.id)) throw (viewer.type === 'customer' ? new NotFoundException('Không tìm thấy tin nhắn.') : new ConflictException('Tin đã tự xoá.'));
    return { ...row, access };
  }

  /** Hạn tự xoá cho tin KHÁCH sắp gửi: theo "Tự xoá tin nhắn sau…" của khách, khi công ty cho phép và DB đã có cột (migration core 0073). */
  private async autoDeleteFor(tenantId: string, db: store.Db, viewer: Viewer): Promise<Date | null> {
    if (viewer.type !== 'customer') return null;
    if (!(await this.privacy.columns(tenantId, db)).expires) return null;
    const privacy = await this.privacy.one(tenantId, db, viewer.id);
    if (privacy.autoDelete === 'off' || !(await this.privacy.tenantSwitches(tenantId, db)).autoDeleteAllowed) return null;
    return autoDeleteExpiry(privacy.autoDelete);
  }

  private async signal(db: store.Db, tenantId: string, viewer: Viewer, conversationId: string): Promise<void> {
    const customers = (await store.activeParticipants(db, conversationId)).filter((m) => m.participant_type === 'customer').map((m) => m.participant_id);
    await writeChanged(db, tenantId, { conversationId, change: 'message', actorType: viewer.type, actorId: viewer.id, customerRecipientIds: customers });
  }

  async edit(tenantId: string, viewer: Viewer, messageId: string, body: unknown, mentions: unknown): Promise<ConnectMessageView> {
    const text = cleanMessageText(body, MAX_BODY);
    if (!text) throw new BadRequestException('Nội dung tin trống.');
    const id = await this.databases.transaction(tenantId, async (db) => {
      const row = await this.ownMessage(tenantId, viewer, messageId, db);
      this.assertActive(row.access);
      if (row.kind === 'call') throw new ConflictException('Không sửa được thẻ cuộc gọi.');
      if (row.kind === 'erp_card') throw new ConflictException('Không sửa được thẻ ERP.');
      if (row.location_meta) throw new ConflictException('Tin chia sẻ vị trí không sửa được. Hãy thu hồi và gửi lại.');
      if (row.deleted_at || row.sender_type !== viewer.type || row.sender_id !== viewer.id) throw new ForbiddenException('Chỉ sửa được tin của chính mình.');
      if (Date.now() - new Date(row.created_at).getTime() > CHAT_EDIT_WINDOW_MINUTES * 60_000) throw new ConflictException(`Chỉ sửa được tin trong ${CHAT_EDIT_WINDOW_MINUTES} phút sau khi gửi.`);
      const members = new Set((await store.activeParticipants(db, row.conversation_id)).map((p) => p.participant_id));
      const kept = Array.isArray(mentions) ? mentions.filter(isUuid).map((m) => m.toLowerCase()).filter((m) => m !== viewer.id && (members.has(m) || (m === CHAT_MENTION_ALL_ID && CHAT_MENTION_ALL_PATTERN.test(text)))) : row.mentions;
      const cipher = await store.messageCipher(db);
      const sealed = store.sealMessageBody(cipher, text, row.kind);
      // `search_tokens` chỉ có khi đã chạy migration 0090 (khi đó mới mã hoá được).
      await db.query(
        `UPDATE connect_schema.messages SET body = $2, mentions = $3::uuid[], edited_at = now(), updated_at = now()${cipher.encrypting ? ', search_tokens = $4::bigint[]' : ''} WHERE id = $1`,
        [row.id, sealed.body, kept, ...(cipher.encrypting ? [sealed.tokens] : [])],
      );
      await this.signal(db, tenantId, viewer, row.conversation_id);
      return row.id;
    });
    return this.one(tenantId, viewer, id);
  }

  /** Thu hồi: tin thành "đã thu hồi" cho mọi người, tệp đính kèm bị xoá khỏi kho. */
  async recall(tenantId: string, viewer: Viewer, messageId: string): Promise<void> {
    const keys = await this.databases.transaction(tenantId, async (db) => {
      const row = await this.ownMessage(tenantId, viewer, messageId, db);
      this.assertActive(row.access);
      if (row.kind === 'call') throw new ConflictException('Không thu hồi được thẻ cuộc gọi.');
      if (row.sender_type !== viewer.type || row.sender_id !== viewer.id) throw new ForbiddenException('Chỉ thu hồi được tin của chính mình.');
      if (row.deleted_at) return [];
      // Thu hồi có hạn theo cấu hình công ty (mặc định 15 phút, 0 = không giới hạn); nhân viên có quyền thu hồi quá hạn thì bỏ qua (ghi nhật ký).
      const { recallWindowMinutes } = await readMessageSettings(db);
      if (!withinRecallWindow(row.created_at, recallWindowMinutes)) {
        if (viewer.type !== 'staff' || !viewer.recallLate) throw new ConflictException(`Đã quá thời hạn thu hồi. ${recallWindowText(recallWindowMinutes)}.`);
        await store.audit(db, { actorType: 'staff', actorId: viewer.id, action: 'message.recall-late', targetType: 'message', targetId: row.id, detail: { conversationId: row.conversation_id, windowMinutes: recallWindowMinutes } });
      }
      const clearTokens = (await store.messageCipher(db)).encrypting ? ', search_tokens = NULL' : '';
      await db.query(`UPDATE connect_schema.messages SET deleted_at = now(), body = '', mentions = '{}', updated_at = now()${clearTokens} WHERE id = $1`, [row.id]);
      await db.query(`DELETE FROM connect_schema.pinned_messages WHERE message_id = $1`, [row.id]);
      const files = (await db.query<{ storage_key: string }>(`DELETE FROM connect_schema.attachments WHERE message_id = $1 RETURNING storage_key`, [row.id])).rows;
      await this.signal(db, tenantId, viewer, row.conversation_id);
      return files.map((f) => f.storage_key);
    });
    if (keys.length > 0) await this.storage.deleteObjects(keys).catch(() => undefined);
  }

  async react(tenantId: string, viewer: Viewer, messageId: string, reaction: unknown): Promise<ConnectMessageView> {
    if (reaction !== null && !isChatReaction(reaction)) throw new BadRequestException(`Cảm xúc không hợp lệ (${CHAT_REACTIONS.join(', ')}).`);
    if (viewer.type === 'customer') await this.limiter?.check('react', tenantId, viewer.id);
    const id = await this.databases.transaction(tenantId, async (db) => {
      const row = await this.ownMessage(tenantId, viewer, messageId, db);
      this.assertActive(row.access);
      if (row.deleted_at) throw new ConflictException('Tin đã được thu hồi.');
      if (row.kind === 'call') throw new ConflictException('Không thả cảm xúc cho thẻ cuộc gọi.');
      if (reaction === null) await db.query(`DELETE FROM connect_schema.message_reactions WHERE message_id = $1 AND participant_type = $2 AND participant_id = $3`, [row.id, viewer.type, viewer.id]);
      else {
        await db.query(
          `INSERT INTO connect_schema.message_reactions (message_id, participant_type, participant_id, reaction) VALUES ($1, $2, $3, $4)
           ON CONFLICT (message_id, participant_type, participant_id) DO UPDATE SET reaction = EXCLUDED.reaction, created_at = now()`,
          [row.id, viewer.type, viewer.id, reaction],
        );
      }
      await this.signal(db, tenantId, viewer, row.conversation_id);
      return row.id;
    });
    return this.one(tenantId, viewer, id);
  }

  private async one(tenantId: string, viewer: Viewer, id: string): Promise<ConnectMessageView> {
    const db = await this.databases.pool(tenantId);
    const row = (await db.query<store.MessageRow>(`SELECT ${store.MESSAGE_COLUMNS} FROM connect_schema.messages WHERE id = $1`, [id])).rows[0];
    return (await this.messageViews(tenantId, viewer, [row]))[0];
  }

  /** Ghim tin: tối đa 5 mỗi hội thoại; nhóm tắt `membersPin` thì chỉ trưởng/phó nhóm. */
  async pin(tenantId: string, viewer: Viewer, messageId: string, on: boolean): Promise<{ pins: ChatPinnedMessageView[] }> {
    const conversationId = await this.databases.transaction(tenantId, async (db) => {
      const row = await this.ownMessage(tenantId, viewer, messageId, db);
      const { access } = row;
      this.assertActive(access);
      if (access.conversation.kind === 'group' && !this.settings(access.conversation).membersPin && !access.admin) throw new ForbiddenException('Nhóm đang tắt quyền ghim của thành viên.');
      if (!on) await db.query(`DELETE FROM connect_schema.pinned_messages WHERE conversation_id = $1 AND message_id = $2`, [row.conversation_id, row.id]);
      else {
        if (row.deleted_at || row.kind !== 'text') throw new ConflictException('Không ghim được tin này.');
        const count = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM connect_schema.pinned_messages WHERE conversation_id = $1 AND message_id <> $2`, [row.conversation_id, row.id])).rows[0].n;
        if (count >= CHAT_MAX_PINS) throw new ConflictException(`Mỗi hội thoại ghim tối đa ${CHAT_MAX_PINS} tin.`);
        await db.query(`INSERT INTO connect_schema.pinned_messages (conversation_id, message_id, pinned_by_type, pinned_by) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [row.conversation_id, row.id, viewer.type, viewer.id]);
      }
      await this.signal(db, tenantId, viewer, row.conversation_id);
      return row.conversation_id;
    });
    return { pins: await this.pins(tenantId, viewer, conversationId) };
  }

  async search(tenantId: string, viewer: Viewer, conversationId: string, query: { q?: unknown; before?: unknown }): Promise<{ messages: ConnectMessageView[]; hasMore: boolean }> {
    const access = await this.access(tenantId, viewer, conversationId);
    const q = typeof query.q === 'string' ? query.q.trim().slice(0, CHAT_SEARCH_MAX_LENGTH) : '';
    if (!q) return { messages: [], hasMore: false };
    const db = await this.databases.pool(tenantId);
    let beforeSeq: number | null = null;
    if (typeof query.before === 'string' && isUuid(query.before)) beforeSeq = Number((await store.messageById(db, access.conversation.id, query.before))?.seq ?? 0) || null;
    // Không tìm ra nội dung tin đã tự xoá (hai phía) và tin ngoài mốc lưu lịch sử của khách đang tìm.
    const columns = await this.privacy.columns(tenantId, db);
    const cutoff = await this.privacy.cutoffFor(tenantId, db, viewer);
    const hidden = notHiddenSql(await this.actionsSchema.ready(tenantId, db), 'm', '$2', '$3');
    // Không phân biệt dấu (như Zalo, cùng kiểu với chat nội bộ): tin đã mã hoá lấy ứng viên theo chỉ mục tìm kiếm mù (biến thể bỏ dấu) rồi giải mã,
    // lọc lại bằng bản bỏ dấu; tin bản rõ cũ lọc bằng bản bỏ dấu trong SQL.
    const cipher = await store.messageCipher(db);
    const condition = blindSearchCondition({
      cipher, field: store.CONNECT_FIELDS.body, query: q, accentSensitive: false,
      tokensColumn: 'm.search_tokens', bodyColumn: 'm.body', plainPredicate: `${foldSql('m.body')} LIKE $4`, nextParam: 8,
    });
    const found = await collectSearchMatches<store.MessageRow>(
      async (after, size) =>
        store.openMessageRows(db, (await db.query<store.MessageRow>(
          `SELECT ${store.MESSAGE_COLUMNS_PREFIXED('m')} FROM connect_schema.messages m
            LEFT JOIN connect_schema.conversation_prefs p ON p.conversation_id = m.conversation_id AND p.participant_type = $2 AND p.participant_id = $3
            WHERE m.conversation_id = $1 AND m.deleted_at IS NULL AND m.kind = 'text' AND ${condition.sql} AND m.seq > coalesce(p.cleared_seq, 0) AND ($5::bigint IS NULL OR m.seq < $5)${hidden}
              AND ${liveMessageSql('m', columns)} AND ($7::timestamptz IS NULL OR m.created_at >= $7)
            ORDER BY m.seq DESC LIMIT $6`,
          [access.conversation.id, viewer.type, viewer.id, `%${foldSearchText(q).replace(LIKE_ESCAPE, (c) => `\\${c}`)}%`, after ? Number(after.seq) : beforeSeq, size, cutoff, ...condition.params],
        )).rows),
      (row) => containsFolded(row.body, q),
      CHAT_SEARCH_PAGE_SIZE,
    );
    return { messages: await this.messageViews(tenantId, viewer, found.rows), hasMore: found.hasMore };
  }

  /**
   * Chuyển tiếp CHỈ giữa các hội thoại Connect mà người chuyển là thành viên (và được gửi tin). Không có đường nào từ/đến chat nội bộ:
   * mã tin Connect không tồn tại trong `chat_schema` và ngược lại.
   */
  async forward(tenantId: string, viewer: Viewer, messageId: string, targetIds: unknown): Promise<{ messages: ConnectMessageView[] }> {
    const targets = Array.isArray(targetIds) ? [...new Set(targetIds.map((id) => requireUuid(id, 'Hội thoại đích')))] : [];
    if (targets.length === 0 || targets.length > CHAT_MAX_FORWARD_TARGETS) throw new BadRequestException(`Chọn từ 1 đến ${CHAT_MAX_FORWARD_TARGETS} hội thoại.`);
    const db = await this.databases.pool(tenantId);
    const source = await this.ownMessage(tenantId, viewer, messageId, db);
    if (source.deleted_at || source.kind !== 'text') throw new ConflictException('Không chuyển tiếp được tin này.');
    const files = await store.openAttachmentRows(db, (await db.query<store.AttachmentRow>(`SELECT id, conversation_id, message_id, uploaded_by_type, uploaded_by, file_name, content_type, size_bytes::text, storage_key, is_image, completed FROM connect_schema.attachments WHERE message_id = $1 AND completed`, [source.id])).rows);
    const encrypting = (await store.messageCipher(db)).encrypting;
    if (files.length > 0 && !this.storage.copyObject) throw new ConflictException('Kho tệp chưa hỗ trợ chuyển tiếp tin có tệp đính kèm.');
    const messages: ConnectMessageView[] = [];
    for (const target of targets) {
      const access = await this.access(tenantId, viewer, target, db);
      this.assertCanPost(access);
      const attachmentIds: string[] = [];
      for (const file of files) {
        const copyId = randomUUID();
        const key = `tenants/${tenantId}/connect/${access.conversation.id}/${copyId}/${encrypting ? connectStorageName(file.file_name, true) : file.storage_key.split('/').pop()}`;
        await (this.storage.copyObject as NonNullable<typeof this.storage.copyObject>)({ from: file.storage_key, to: key });
        await this.databases.transaction(tenantId, async (tx) => {
          await store.insertAttachment(tx, { id: copyId, conversationId: access.conversation.id, uploadedByType: viewer.type, uploadedBy: viewer.id, fileName: file.file_name, contentType: file.content_type, sizeBytes: Number(file.size_bytes), storageKey: key, isImage: file.is_image });
          await store.completeAttachment(tx, copyId);
        });
        attachmentIds.push(copyId);
      }
      const sent = await this.messaging.send(tenantId, asActor(viewer), access.conversation.id, { body: source.body, attachmentIds, mentions: [] });
      messages.push((await this.messageViews(tenantId, viewer, [sent.row]))[0]);
    }
    return { messages };
  }

  /* ------------------------------------ Tuỳ chọn, đọc ------------------------------------ */

  async updatePrefs(tenantId: string, viewer: Viewer, conversationId: string, request: UpdateConnectConversationRequest): Promise<ConnectConversationView> {
    const access = await this.access(tenantId, viewer, conversationId);
    const setsAlias = typeof request === 'object' && request !== null && 'alias' in request;
    // Kiểm hết đầu vào TRƯỚC khi ghi: tên gợi nhớ chỉ cho hội thoại 1-1.
    let alias: string | null = null;
    if (setsAlias) {
      if (access.conversation.kind !== 'direct') throw new BadRequestException('Chỉ đặt tên gợi nhớ cho hội thoại 1-1.');
      alias = cleanConnectAlias(request.alias);
    }
    const db = await this.databases.pool(tenantId);
    await db.query(`INSERT INTO connect_schema.conversation_prefs (conversation_id, participant_type, participant_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [access.conversation.id, viewer.type, viewer.id]);
    const sets: string[] = ['updated_at = now()'];
    const values: unknown[] = [access.conversation.id, viewer.type, viewer.id];
    const param = (value: unknown) => {
      values.push(value);
      return `$${values.length}`;
    };
    if (typeof request?.muted === 'boolean') {
      sets.push(`muted = ${param(request.muted)}`);
      let until: Date | null = null;
      if (request.muted && request.mutedUntil) {
        until = new Date(request.mutedUntil);
        if (Number.isNaN(until.getTime()) || until.getTime() <= Date.now()) throw new BadRequestException('Thời điểm bật lại thông báo không hợp lệ.');
      }
      sets.push(`muted_until = ${param(until)}`);
    }
    if (typeof request?.pinned === 'boolean') sets.push(`pinned_at = ${request.pinned ? 'now()' : 'NULL'}`);
    if (typeof request?.markedUnread === 'boolean') sets.push(`marked_unread = ${param(request.markedUnread)}`);
    if (typeof request?.hidden === 'boolean') sets.push(`hidden_at = ${request.hidden ? 'now()' : 'NULL'}`);
    await db.query(`UPDATE connect_schema.conversation_prefs SET ${sets.join(', ')} WHERE conversation_id = $1 AND participant_type = $2 AND participant_id = $3`, values);
    if (setsAlias) {
      try {
        await db.query(`UPDATE connect_schema.conversation_prefs SET alias = $4, updated_at = now() WHERE conversation_id = $1 AND participant_type = $2 AND participant_id = $3`, [access.conversation.id, viewer.type, viewer.id, alias]);
      } catch (error) {
        // DB doanh nghiệp chưa chạy migration core 0070 (chưa có cột `alias`).
        if (store.isMissingColumn(error)) throw new ServiceUnavailableException('Tính năng này chưa sẵn sàng cho doanh nghiệp của bạn, vui lòng thử lại sau khi hệ thống được cập nhật.');
        throw error;
      }
    }
    // Báo các thiết bị KHÁC của chính người này làm mới (như `prefs.changed` của chat nội bộ): tín hiệu chỉ mang id hội thoại, không mang tên gợi nhớ hay tuỳ chọn.
    if (sets.length > 1 || setsAlias) {
      await writeChanged(db, tenantId, { conversationId: access.conversation.id, change: 'conversation', actorType: viewer.type, actorId: viewer.id, customerRecipientIds: viewer.type === 'customer' ? [viewer.id] : [] }).catch(() => undefined);
    }
    return (await this.conversationViews(tenantId, { ...viewer }, [access.conversation.id]))[0] ?? (await this.forceView(tenantId, viewer, access.conversation.id));
  }

  /**
   * Ai nhận "đang gõ" khi NHÂN VIÊN gõ trong một hội thoại (realtime-api hỏi bằng cookie của nhân viên; quyền như mọi đường đọc, ngoài phạm vi 404).
   * Khách trong hội thoại + nhân viên khác cùng hội thoại (thành viên, người phụ trách), không gồm chính người gõ. Nhóm đã giải tán: không ai.
   */
  async staffTypingAudience(tenantId: string, viewer: Viewer, conversationId: unknown): Promise<StaffTypingAudience> {
    if (viewer.type !== 'staff') throw new NotFoundException('Không tìm thấy hội thoại.');
    const access = await this.access(tenantId, viewer, conversationId);
    if (access.conversation.dissolved_at) throw new NotFoundException('Không tìm thấy hội thoại.');
    const db = await this.databases.pool(tenantId);
    const conversation = access.conversation;
    const participants = await store.activeParticipants(db, conversation.id);
    const me = viewer.id;
    const staff = participants.filter((m) => m.participant_type === 'staff').map((m) => m.participant_id);
    if (conversation.kind === 'direct') staff.push(...[conversation.assigned_user_id, conversation.peer_staff_id].filter((id): id is string => Boolean(id)));
    const owner = conversation.kind === 'direct' ? (conversation.peer_staff_id ?? conversation.assigned_user_id ?? null) : null;
    // Khách chỉ được biết nhân viên đã hiện với họ (như `people` của khách): thành viên nhóm, người phụ trách hội thoại 1-1, hoặc nhân viên đã nhắn trong đó.
    const visibleToCustomers = conversation.kind === 'group'
      ? access.member
      : owner === me || (await this.staffPosters(db, [conversation.id])).has(`${conversation.id}:${me}`);
    return {
      customers: participants.filter((m) => m.participant_type === 'customer').map((m) => m.participant_id),
      staffUserIds: [...new Set(staff)].filter((id) => id !== me),
      name: viewer.name,
      visibleToCustomers,
    };
  }

  /** Cuộc vừa bị ẩn không còn trong danh sách nhưng vẫn phải trả được trạng thái mới cho người gọi. */
  private async forceView(tenantId: string, viewer: Viewer, id: string): Promise<ConnectConversationView> {
    const db = await this.databases.pool(tenantId);
    await db.query(`UPDATE connect_schema.conversation_prefs SET hidden_at = NULL WHERE conversation_id = $1 AND participant_type = $2 AND participant_id = $3 AND false`, [id, viewer.type, viewer.id]);
    const [view] = await this.conversationViews(tenantId, viewer, [id]);
    if (view) return view;
    const access = await this.access(tenantId, viewer, id);
    return { id, kind: access.conversation.kind, title: access.conversation.title ?? '', peerUserId: null, memberIds: [], memberCount: 0, myRole: null, muted: false, unreadCount: 0, unreadMentionCount: 0, lastMessage: null, lastMessageAt: null, createdAt: store.iso(access.conversation.created_at) as string, avatarVersion: null, people: [], alias: null, dissolvedAt: store.iso(access.conversation.dissolved_at) };
  }

  /** Xoá lịch sử phía mình (`delete`: kèm ẩn khỏi danh sách). Người khác vẫn thấy đủ. */
  async clear(tenantId: string, viewer: Viewer, conversationId: string, hide: boolean): Promise<void> {
    const access = await this.access(tenantId, viewer, conversationId);
    const db = await this.databases.pool(tenantId);
    await db.query(
      `INSERT INTO connect_schema.conversation_prefs (conversation_id, participant_type, participant_id, cleared_seq, hidden_at)
       VALUES ($1, $2, $3, coalesce((SELECT max(seq) FROM connect_schema.messages WHERE conversation_id = $1), 0), CASE WHEN $4 THEN now() END)
       ON CONFLICT (conversation_id, participant_type, participant_id) DO UPDATE SET cleared_seq = EXCLUDED.cleared_seq, hidden_at = CASE WHEN $4 THEN now() ELSE connect_schema.conversation_prefs.hidden_at END, updated_at = now()`,
      [access.conversation.id, viewer.type, viewer.id, hide],
    );
    await store.markRead(db, access.conversation.id, viewer.type, viewer.id);
  }

  async markRead(tenantId: string, viewer: Viewer, conversationId: string): Promise<{ lastReadSeq: number }> {
    const access = await this.access(tenantId, viewer, conversationId);
    const lastReadSeq = await this.databases.transaction(tenantId, async (db) => {
      const key = [access.conversation.id, viewer.type, viewer.id];
      const before = await db.query<{ seq: string }>(
        `SELECT last_read_seq::text AS seq FROM connect_schema.reads WHERE conversation_id = $1 AND participant_type = $2 AND participant_id = $3`,
        key,
      );
      const seq = await store.markRead(db, access.conversation.id, viewer.type, viewer.id);
      const delivered = await db.query(
        `UPDATE connect_schema.reads SET last_delivered_seq = GREATEST(last_delivered_seq, last_read_seq), delivered_at = now() WHERE conversation_id = $1 AND participant_type = $2 AND participant_id = $3 AND last_delivered_seq < last_read_seq`,
        key,
      );
      const unmarked = await db.query(
        `UPDATE connect_schema.conversation_prefs SET marked_unread = false WHERE conversation_id = $1 AND participant_type = $2 AND participant_id = $3 AND marked_unread = true`,
        key,
      );
      // Chỉ phát sự kiện khi THỰC SỰ có đổi (vị trí đã đọc tiến, đã nhận, hoặc bỏ "đánh dấu chưa đọc"). Phát vô điều kiện làm giao diện nhận sự kiện, tải lại
      // rồi lại "đánh dấu đã đọc" => vòng lặp vô tận (hàng trăm sự kiện mỗi phút cho một khách đang mở chat).
      const advanced = before.rows.length === 0 || Number(before.rows[0].seq) !== seq;
      if (advanced || (delivered.rowCount ?? 0) > 0 || (unmarked.rowCount ?? 0) > 0) {
        const customers = (await store.activeParticipants(db, access.conversation.id)).filter((m) => m.participant_type === 'customer').map((m) => m.participant_id);
        await writeChanged(db, tenantId, { conversationId: access.conversation.id, change: 'read', actorType: viewer.type, actorId: viewer.id, customerRecipientIds: customers });
      }
      return seq;
    });
    return { lastReadSeq };
  }

  async readAll(tenantId: string, viewer: Viewer, ids: readonly string[]): Promise<{ count: number }> {
    const views = await this.conversationViews(tenantId, viewer, ids);
    let count = 0;
    for (const view of views) {
      if (view.unreadCount > 0 || view.markedUnread) {
        await this.markRead(tenantId, viewer, view.id);
        count += 1;
      }
    }
    return { count };
  }
}

interface PrefRow {
  readonly conversation_id: string;
  /** Cột của migration core 0070 (`SELECT *` nên DB chưa có cột thì vắng). */
  readonly alias?: string | null;
  readonly muted: boolean;
  readonly muted_until: Date | null;
  readonly pinned_at: Date | null;
  readonly hidden_at: Date | null;
  readonly marked_unread: boolean;
  readonly cleared_seq: string;
}
