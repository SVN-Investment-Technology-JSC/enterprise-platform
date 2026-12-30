import { randomUUID } from 'node:crypto';
import {
  appLinksFromEnv,
  CONNECT_CHAT_LIST_LIMIT,
  CONNECT_FEATURE_KEY,
  CONNECT_INVITE_EXPIRY_HOURS_OPTIONS,
  CONNECT_LIMIT_CUSTOMERS,
  CONNECT_LIMIT_FILE_MB,
  CONNECT_LIMIT_STORAGE_MB,
  CONNECT_MESSAGE_PERMISSIONS,
  CONNECT_MODERATION_REASON_MIN,
  addPeopleRequestOf,
  CONNECT_GROUP_ADD_REQUEST_CODE,
  CONNECT_PERMISSIONS,
  moderationReason,
  cleanDisplayName,
  cleanMessageText,
  localPhoneLabel,
  normalizePhone,
  type AssignmentHistory,
  type AttachmentUrl,
  type ConnectCompanyLink,
  type ConnectInboxCounts,
  INBOX_TABS,
  type InboxTab,
  type ConnectLabel,
  type ConnectScopeSettings,
  type ConnectStaffCapabilities,
  type ConversationStatus,
  type CreateInvitationBody,
  type CreateCustomerBody,
  type CreateCustomerResponse,
  type CreateInvitationResponse,
  type CustomerShare,
  type ShareCustomerBody,
  type ShareLevel,
  SHARE_LEVELS,
  type InitiateAttachmentResponse,
  type InternalNote,
  type QuickInviteBody,
  type QuickInviteResponse,
  type QuickInviteZalo,
  type ReentryLinkResponse,
  type ResendLinkResponse,
  type StaffConversation,
  type StaffCustomer,
  type StaffInvitation,
} from '@enterprise-platform/contracts-connect';
import { expandUnitIds, membersOfUnits } from '@enterprise-platform/platform-data-scope';
import { isTenantAdmin, tenantActionHeld, type TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';
import type { ConnectDatabases, ConnectLimits } from './connect-deps.js';
import { writeAccessGranted, writeAssigned, writeChanged, writeNotice } from './connect-events.js';
import { cleanFileName, DEFAULT_CONNECT_FILE_MB, isImageType, staffFileTypeAllowed, connectStorageName, type ConnectStorage, type FileScanner } from './connect-files.js';
import { ConnectChat, type Viewer } from './connect-chat.service.js';
import { settingsRow, type ScopeActor, type ScopeContext } from './connect-scope.js';
import { afterMembersAdded } from './connect-invite-trace.js';
import { requireUuid } from './connect-messaging.js';
import { blindSearchCondition, foldSearchText } from '@enterprise-platform/platform-chat/message-crypto';
import { foldSql } from './connect-fold-sql.js';
import * as store from './connect-store.js';
import { randomToken, sha256 } from './connect-store.js';

const DOWNLOAD_TTL_SECONDS = 120;
const STATUSES: readonly ConversationStatus[] = ['open', 'pending', 'resolved'];
const INVITE_MAX_HOURS = 24 * 90;
const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Thoát ký tự đặc biệt của LIKE. */
function escapeLike(value: string): string {
  return value.slice(0, 80).replace(/[\\%_]/g, (m) => '\\' + m);
}

/** Phần Zalo mà nhân viên dùng: mẫu lời mời đã cấu hình chưa, và gửi lời mời. Hiện thực ở `ZaloOaService`. */
export interface StaffZaloPort {
  noticeReady(kind: 'invite'): Promise<boolean>;
  sendInvite(input: { phoneE164: string; name: string; link: string; trackingId: string }): Promise<unknown>;
}

export type StaffPrincipal = Pick<TenantUserPrincipal, 'tenantId' | 'userId' | 'displayName' | 'roles' | 'permissions' | 'authorizationRevision'>;

export interface InboxQuery {
  /** `open|pending|resolved` hoặc `active` (chưa xong). */
  readonly status?: unknown;
  /** Tab của màn "Khách hàng": `mine|waiting|all|done` (xem `InboxTab`). */
  readonly tab?: unknown;
  readonly assignee?: unknown;
  readonly kind?: unknown;
  readonly label?: unknown;
  readonly q?: unknown;
  readonly unread?: unknown;
  readonly before?: unknown;
  readonly limit?: unknown;
}

/** Quyền của nhân viên theo danh mục connect.* (quản trị tenant có đủ). `manage` đã bao hàm `view` qua TENANT_ACTION_IMPLIES. */
export function staffCan(p: Pick<StaffPrincipal, 'roles' | 'permissions'>, action: string): boolean {
  return isTenantAdmin(p.roles) || p.permissions.includes('tenant.manage') || tenantActionHeld(p.permissions, action);
}

/** Được chat với khách (ít nhất là khách của mình): `connect.inbox.view` hoặc `connect.invite.manage`. Xem `ConnectStaffService.requireAccess`. */
export function staffHasAccess(p: Pick<StaffPrincipal, 'roles' | 'permissions'>): boolean {
  return staffCan(p, CONNECT_PERMISSIONS.inboxView) || staffCan(p, CONNECT_PERMISSIONS.inviteManage);
}

/**
 * API của NHÂN VIÊN (Customer Inbox). Người gọi là người dùng ERP đã giải quyền từ DB (`authorizedPrincipal`); khách không bao giờ tới được đây vì thẻ khách
 * không phải JWT của Platform. Ghi chú nội bộ chỉ nằm ở các hàm của lớp này.
 */
export class ConnectStaffService {
  constructor(
    private readonly databases: ConnectDatabases,
    private readonly limits: ConnectLimits,
    private readonly chat: ConnectChat,
    private readonly storage: ConnectStorage,
    private readonly scanner: FileScanner,
    private readonly portalOrigin: string | null,
    /** Gửi link mời qua Zalo (OA chung); vắng = tính năng ẩn. */
    private readonly zalo: StaffZaloPort | null = null,
  ) {}

  /* --------------------------------- Quyền --------------------------------- */

  async capabilities(p: StaffPrincipal): Promise<ConnectStaffCapabilities> {
    let enabled = true;
    try {
      await this.limits.assertFeature(p.tenantId, CONNECT_FEATURE_KEY);
    } catch {
      enabled = false;
    }
    const view = staffCan(p, CONNECT_PERMISSIONS.inboxView);
    return {
      enabled,
      canChat: enabled && staffHasAccess(p),
      canView: enabled && view,
      canManage: enabled && staffCan(p, CONNECT_PERMISSIONS.inboxManage),
      canInvite: enabled && staffCan(p, CONNECT_PERMISSIONS.inviteManage),
      canManageGroups: enabled && staffCan(p, CONNECT_PERMISSIONS.groupManage),
      canViewAll: enabled && staffCan(p, CONNECT_PERMISSIONS.customerViewAll),
      canMessageAnyCustomer: enabled && staffCan(p, CONNECT_PERMISSIONS.customerMessage),
      canManageSharedInbox: enabled && staffCan(p, CONNECT_PERMISSIONS.inboxShared),
      canConfigure: enabled && this.canConfigure(p),
      canRotateCompanyLink: enabled && this.canConfigure(p),
      canModerate: enabled && staffCan(p, CONNECT_PERMISSIONS.moderate),
      canSendZalo: enabled && staffCan(p, CONNECT_PERMISSIONS.inviteManage) && Boolean(this.zalo) && (await this.zalo?.noticeReady('invite').catch(() => false)) === true,
      canCall: enabled && staffHasAccess(p) && (await this.meetingEnabled(p.tenantId)),
      portalOrigin: this.portalOrigin,
      app: appLinksFromEnv(),
      tenantName: await this.chat.tenantDisplayName(p.tenantId).catch(() => ''),
    };
  }

  /** Mọi route nhân viên: tính năng bật cho tenant VÀ có đúng quyền. */
  async require(p: StaffPrincipal, action: string): Promise<void> {
    try {
      await this.limits.assertFeature(p.tenantId, CONNECT_FEATURE_KEY);
    } catch {
      throw new ForbiddenException('Công ty chưa được bật tính năng Khách hàng (ERP Connect).');
    }
    if (!staffCan(p, action)) throw new ForbiddenException('Bạn chưa được cấp quyền này.');
  }

  /**
   * Cổng chung của mọi đường "dùng Khách hàng" (danh sách, khung chat, tệp, gọi...): tính năng bật VÀ giữ `connect.inbox.view` hoặc `connect.invite.manage`.
   * Người chỉ có quyền mời thì phạm vi hẹp (`ScopeActor.personalOnly`): chỉ khách của mình; mọi đường đọc vẫn lọc theo phạm vi ở máy chủ.
   */
  async requireAccess(p: StaffPrincipal): Promise<void> {
    try {
      await this.limits.assertFeature(p.tenantId, CONNECT_FEATURE_KEY);
    } catch {
      throw new ForbiddenException('Công ty chưa được bật tính năng Khách hàng (ERP Connect).');
    }
    if (!staffHasAccess(p)) throw new ForbiddenException('Bạn chưa được cấp quyền này.');
  }

  /** Công ty có tính năng họp bằng link (dùng cho nút "Gọi" với khách). */
  private async meetingEnabled(tenantId: string): Promise<boolean> {
    try {
      await this.limits.assertFeature(tenantId, 'feature.meeting_link');
      return true;
    } catch {
      return false;
    }
  }

  private canConfigure(p: StaffPrincipal): boolean {
    return isTenantAdmin(p.roles) || p.permissions.includes('tenant.manage');
  }

  /** Quyền xem khách của nhân viên (tính từ vai trò/quyền đã giải). */
  scopeActor(p: StaffPrincipal): ScopeActor {
    const personalOnly = !staffCan(p, CONNECT_PERMISSIONS.inboxView);
    return {
      userId: p.userId,
      viewAll: !personalOnly && staffCan(p, CONNECT_PERMISSIONS.customerViewAll),
      inboxShared: !personalOnly && staffCan(p, CONNECT_PERMISSIONS.inboxShared),
      messageAny: !personalOnly && staffCan(p, CONNECT_PERMISSIONS.customerMessage),
      personalOnly,
      // Phạm vi đã tính được giữ theo số hiệu quyền của lượt kiểm quyền này (xem `ConnectScope.context`).
      revision: p.authorizationRevision,
    };
  }

  private scopeCtx(p: StaffPrincipal): Promise<ScopeContext> {
    return this.chat.scope.context(p.tenantId, this.scopeActor(p));
  }

  /** Nhân viên được đổi mức chia sẻ / giao trao đổi / chuyển phụ trách: người phụ trách, người quản lý hộp thư, người xem tất cả. */
  private canShareCustomer(p: StaffPrincipal, ownerUserId: string | null): boolean {
    return ownerUserId === p.userId || staffCan(p, CONNECT_PERMISSIONS.inboxManage) || staffCan(p, CONNECT_PERMISSIONS.customerViewAll);
  }

  /** Khách phải nằm trong phạm vi của nhân viên, nếu không trả 404 (không lộ khách có tồn tại hay không). */
  private async assertCustomerVisible(p: StaffPrincipal, db: store.Db, customerId: string): Promise<void> {
    if (!(await this.chat.scope.canSee(db, await this.scopeCtx(p), customerId))) throw new NotFoundException('Không tìm thấy khách.');
  }

  private async ownerOf(db: store.Db, customerId: string): Promise<string | null> {
    return (await db.query<{ assigned_user_id: string | null }>(`SELECT assigned_user_id FROM connect_schema.conversations WHERE kind = 'direct' AND peer_staff_id IS NULL AND customer_id = $1`, [customerId])).rows[0]?.assigned_user_id ?? null;
  }

  private async conversationFor(p: StaffPrincipal, id: string, mode: 'read' | 'write' = 'read'): Promise<store.ConversationRow> {
    await this.requireAccess(p);
    const conversationId = requireUuid(id, 'Mã hội thoại');
    const db = await this.databases.pool(p.tenantId);
    const conversation = await store.conversationById(db, conversationId);
    if (!conversation) throw new NotFoundException('Không tìm thấy hội thoại.');
    if (conversation.kind === 'group' && !(await store.isParticipant(db, conversation.id, 'staff', p.userId))) {
      // Khách nhờ "Thêm người" mà chưa có người phụ trách: người giữ Hộp thư chung được biết để bấm "Nhận" (vào nhóm). Người khác: như nhóm không tồn tại.
      if (addPeopleRequestOf(conversation.group_settings) && !conversation.dissolved_at && this.scopeActor(p).inboxShared) {
        throw new ForbiddenException({ message: 'Khách nhờ thêm người vào nhóm này.', code: CONNECT_GROUP_ADD_REQUEST_CODE });
      }
      throw new NotFoundException('Không tìm thấy hội thoại.');
    }
    if (conversation.kind === 'direct' && conversation.peer_staff_id) {
      // Hội thoại riêng: chỉ nhân viên đó (kể cả quản trị cũng không đọc hội thoại riêng của người khác).
      if (conversation.peer_staff_id !== p.userId) throw new NotFoundException('Không tìm thấy hội thoại.');
    } else if (conversation.kind === 'direct' && conversation.customer_id) await this.assertCustomerVisible(p, db, conversation.customer_id);
    void mode;
    return conversation;
  }

  /**
   * "Nhận" yêu cầu "Thêm người" của khách (nhóm chưa có người phụ trách nhận): người giữ Hộp thư chung vào nhóm làm thành viên để tự thêm người phù hợp. Người đầu tiên
   * nhận thì yêu cầu hết; người sau nhận 409. Đã là thành viên: trả nhóm luôn.
   */
  async takeAddPeopleRequest(p: StaffPrincipal, id: string): Promise<StaffConversation> {
    await this.requireAccess(p);
    if (!this.scopeActor(p).inboxShared) throw new ForbiddenException('Bạn chưa được cấp quyền Hộp thư chung.');
    const conversationId = requireUuid(id, 'Mã hội thoại');
    await this.databases.transaction(p.tenantId, async (db) => {
      const row = (await db.query<{ id: string; kind: string; dissolved_at: Date | null; group_settings: unknown }>(
        `SELECT id, kind, dissolved_at, group_settings FROM connect_schema.conversations WHERE id = $1 FOR UPDATE`,
        [conversationId],
      )).rows[0];
      if (!row || row.kind !== 'group') throw new NotFoundException('Không tìm thấy hội thoại.');
      const member = await store.isParticipant(db, row.id, 'staff', p.userId);
      const request = addPeopleRequestOf(row.group_settings);
      if (!request) {
        if (member) return;
        throw new NotFoundException('Yêu cầu đã có người nhận.');
      }
      if (row.dissolved_at) throw new ForbiddenException('Nhóm đã giải tán.');
      if (!member) await store.addParticipant(db, row.id, 'staff', p.userId);
      await db.query(`UPDATE connect_schema.conversations SET group_settings = group_settings - 'addPeopleRequest', updated_at = now() WHERE id = $1`, [row.id]);
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'group.take-add-request', targetType: 'conversation', targetId: row.id, detail: { customerId: request.customerId } });
      const customers = (await store.activeParticipants(db, row.id)).filter((m) => m.participant_type === 'customer').map((m) => m.participant_id);
      await writeChanged(db, p.tenantId, { conversationId: row.id, change: 'members', actorType: 'staff', actorId: p.userId, customerRecipientIds: customers });
    });
    return this.conversation(p, conversationId);
  }

  /* -------------------------------- Hộp thư -------------------------------- */

  /**
   * Điều kiện chung của hộp thư: phạm vi xem (khách trong phạm vi, hội thoại 1-1 riêng của chính mình, nhóm mình tham gia) và tab của màn "Khách hàng".
   * `$1` luôn là mã nhân viên đang xem. Dùng chung cho danh sách và số đếm của tab để hai bên luôn khớp nhau.
   */
  private async inboxWhere(p: StaffPrincipal, query: Pick<InboxQuery, 'status' | 'tab'>, values: unknown[]): Promise<string[]> {
    const where: string[] = [];
    const param = (value: unknown): string => {
      values.push(value);
      return `$${values.length}`;
    };
    // Hội thoại riêng với khách: chỉ khách trong phạm vi của nhân viên (người phụ trách, được giao, cùng nhánh theo mức chia sẻ, hộp thư chung...).
    // Hội thoại 1-1 RIÊNG (peer_staff_id) chỉ hiện cho đúng nhân viên đó; hội thoại chính theo phạm vi.
    where.push(`(c.kind = 'group' OR c.peer_staff_id = $1 OR (c.peer_staff_id IS NULL AND ${this.chat.scope.predicate(await this.scopeCtx(p), 'ca', values)}))`);
    // Nhóm: chỉ thành viên nhóm mới thấy (kể cả người có quyền quản lý nhóm, ban lãnh đạo).
    where.push(`(c.kind = 'direct' OR EXISTS (SELECT 1 FROM connect_schema.participants gp WHERE gp.conversation_id = c.id AND gp.participant_type = 'staff' AND gp.participant_id = $1 AND gp.left_at IS NULL))`);
    if (query.status === 'active') where.push(`c.status <> 'resolved'`);
    else if (typeof query.status === 'string' && (STATUSES as readonly string[]).includes(query.status)) where.push(`c.status = ${param(query.status)}`);
    // Tab: Của tôi = mình phụ trách, mình được mời vào, hội thoại riêng của mình, nhóm mình tham gia (chưa xong); Chờ nhận = hội thoại chính chưa ai phụ trách (chưa xong);
    // Đã xong = `resolved`; Tất cả = không lọc thêm.
    const memberSql = `EXISTS (SELECT 1 FROM connect_schema.participants mp WHERE mp.conversation_id = c.id AND mp.participant_type = 'staff' AND mp.participant_id = $1 AND mp.left_at IS NULL)`;
    // Nhóm đã giải tán rời khỏi "Của tôi" (vẫn ở "Tất cả" để đọc lại lịch sử).
    if (query.tab === 'mine') where.push(`c.status <> 'resolved' AND c.dissolved_at IS NULL AND (c.assigned_user_id = $1 OR c.peer_staff_id = $1 OR ${memberSql})`);
    else if (query.tab === 'waiting') where.push(`c.status <> 'resolved' AND c.kind = 'direct' AND c.peer_staff_id IS NULL AND c.assigned_user_id IS NULL`);
    else if (query.tab === 'done') where.push(`c.status = 'resolved'`);
    return where;
  }

  /** Số hội thoại của hai tab "Của tôi" và "Chờ nhận" (huy hiệu), cùng điều kiện với danh sách. */
  async inboxCounts(p: StaffPrincipal): Promise<ConnectInboxCounts> {
    await this.requireAccess(p);
    const db = await this.databases.pool(p.tenantId);
    const count = async (tab: InboxTab): Promise<number> => {
      const values: unknown[] = [p.userId];
      const where = await this.inboxWhere(p, { tab }, values);
      const result = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM connect_schema.conversations c ${store.CUSTOMER_JOIN} WHERE c.dissolved_at IS NULL AND ${where.join(' AND ')}`, values);
      return result.rows[0]?.n ?? 0;
    };
    return { mine: await count('mine'), waiting: await count('waiting') };
  }

  async conversations(p: StaffPrincipal, query: InboxQuery): Promise<StaffConversation[]> {
    await this.requireAccess(p);
    const db = await this.databases.pool(p.tenantId);
    const values: unknown[] = [p.userId];
    /** Thêm một tham số và trả chỗ giữ `$n` của nó. */
    const param = (value: unknown): string => {
      values.push(value);
      return `$${values.length}`;
    };
    const tab = typeof query.tab === 'string' && (INBOX_TABS as readonly string[]).includes(query.tab) ? (query.tab as InboxTab) : undefined;
    const where = await this.inboxWhere(p, { status: query.status, tab }, values);
    if (query.kind === 'direct' || query.kind === 'group') where.push(`c.kind = ${param(query.kind)}`);
    if (query.assignee === 'me') where.push('c.assigned_user_id = $1');
    else if (query.assignee === 'unassigned') where.push('c.assigned_user_id IS NULL');
    else if (typeof query.assignee === 'string' && UUID_TEXT.test(query.assignee)) where.push(`c.assigned_user_id = ${param(query.assignee)}`);
    if (typeof query.label === 'string' && UUID_TEXT.test(query.label)) {
      where.push(`EXISTS (SELECT 1 FROM connect_schema.conversation_labels cl WHERE cl.conversation_id = c.id AND cl.label_id = ${param(query.label)})`);
    }
    if (typeof query.q === 'string' && query.q.trim()) {
      // Không phân biệt dấu (như Zalo): tên khách, tên nhóm, chủ đề so theo bản bỏ dấu; tin cuối đã mã hoá khớp theo HMAC tiền tố từ (biến thể bỏ dấu).
      const like = param(`%${escapeLike(foldSearchText(query.q.trim()))}%`);
      const preview = blindSearchCondition({
        cipher: await store.messageCipher(db), field: store.CONNECT_FIELDS.preview, query: query.q.trim(), accentSensitive: false,
        tokensColumn: 'c.preview_tokens', bodyColumn: `coalesce(c.last_message_preview, '')`, plainPredicate: `${foldSql(`coalesce(c.last_message_preview, '')`)} LIKE ${like}`,
        nextParam: values.length + 1,
      });
      values.push(...preview.params);
      where.push(
        `(${foldSql(`coalesce(ca.display_name, '')`)} LIKE ${like} OR ${foldSql(`coalesce(c.title, '')`)} LIKE ${like} OR ${foldSql(`coalesce(ip.subject, '')`)} LIKE ${like} OR ${preview.sql})`,
      );
    }
    const before = typeof query.before === 'string' ? new Date(query.before) : null;
    if (before && !Number.isNaN(before.getTime())) where.push(`coalesce(c.last_message_at, c.created_at) < ${param(before)}`);
    const limit = Math.min(Math.max(Number(query.limit) || 40, 1), 100);
    const unreadOnly = query.unread === true || query.unread === 'true';
    const unreadSql = `(SELECT count(*)::int FROM connect_schema.messages m WHERE m.conversation_id = c.id AND m.deleted_at IS NULL AND m.sender_type = 'customer'
        AND m.seq > coalesce((SELECT r.last_read_seq FROM connect_schema.reads r WHERE r.conversation_id = c.id AND r.participant_type = 'staff' AND r.participant_id = $1), 0))`;
    const sql = `SELECT * FROM (
        SELECT c.id, c.kind, c.title, c.customer_id, c.status, c.assigned_user_id, c.peer_staff_id, c.last_message_at, c.last_message_preview, c.created_at,
               ca.display_name AS customer_name, ca.status AS customer_status, ca.created_at AS customer_created_at, ca.last_seen_at AS customer_last_seen,
               ip.subject AS phone, (ip.verified_at IS NOT NULL) AS phone_verified, ca.verification AS customer_verification, ca.joined_at AS customer_joined_at, ca.share_level AS customer_share_level, ${unreadSql} AS unread
          FROM connect_schema.conversations c ${store.CUSTOMER_JOIN}
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ) c ${unreadOnly ? 'WHERE unread > 0' : ''}
      ORDER BY coalesce(last_message_at, created_at) DESC LIMIT ${limit}`;
    const result = await db.query<ConversationListRow>(sql, values);
    return this.toConversations(p, db, result.rows);
  }

  /**
   * Hội thoại khách hiện trong DANH SÁCH CHAT NỘI BỘ của nhân viên (web và mobile, nhãn "Khách"), luật user chốt 20/12: khách MÌNH PHỤ TRÁCH (khách mình mời,
   * khách mình đã Nhận; chuyển cho người khác thì thôi hiện), hoặc khách mình ĐƯỢC THÊM QUYỀN xem: được chia sẻ đích danh / chia sẻ cho đơn vị mình (còn hạn),
   * được thêm làm thành viên hội thoại; cộng hội thoại 1-1 riêng của mình với khách. Khách chỉ thấy nhờ mức chia sẻ "Toàn công ty"/"Phòng ban" hay Hộp thư chung
   * thì KHÔNG vào danh sách chat (vẫn ở màn Khách hàng). Không lọc trạng thái (bấm "Xong" vẫn còn như chat thường);
   * khách đã bị xoá thì bỏ; hội thoại tự ẩn thì hiện lại khi có tin mới. Mới nhất trước, tối đa {@link CONNECT_CHAT_LIST_LIMIT}.
   *
   * NHÓM KHÁCH (luật 23/12): nhóm khách MÌNH LÀ THÀNH VIÊN cũng hiện ở đây (nhãn "Khách" + biểu tượng nhóm), đúng theo tập nhóm mà "Đánh dấu đã đọc tất cả" của
   * danh sách chat đã tính (xem {@link readAll}). Dựa theo THÀNH VIÊN (không phải quyền `connect.group.manage`): người quản lý nhóm vẫn thấy mọi nhóm ở MÀN KHÁCH HÀNG,
   * còn danh sách chat chỉ là nhóm của chính mình — không rò nhóm mình không tham gia. Nhóm đã giải tán vẫn hiện để đọc lại lịch sử (kèm dấu "Đã giải tán").
   */
  async chatList(p: StaffPrincipal): Promise<StaffConversation[]> {
    await this.requireAccess(p);
    const db = await this.databases.pool(p.tenantId);
    const { unitChain } = await this.scopeCtx(p);
    const result = await db.query<ConversationListRow>(
      `SELECT c.id, c.kind, c.title, c.customer_id, c.status, c.assigned_user_id, c.peer_staff_id, c.last_message_at, c.last_message_preview, c.created_at,
              ca.display_name AS customer_name, ca.status AS customer_status, ca.created_at AS customer_created_at, ca.last_seen_at AS customer_last_seen,
              ip.subject AS phone, (ip.verified_at IS NOT NULL) AS phone_verified, ca.verification AS customer_verification, ca.joined_at AS customer_joined_at, ca.share_level AS customer_share_level, 0 AS unread
         FROM connect_schema.conversations c ${store.CUSTOMER_JOIN}
        WHERE ca.status IS DISTINCT FROM 'deleted'
          AND (
               -- Hội thoại 1-1 với khách: mình phụ trách / 1-1 riêng / được thêm làm thành viên / được chia sẻ quyền (đích danh hoặc theo đơn vị).
               (c.kind = 'direct' AND c.dissolved_at IS NULL
                AND (c.assigned_user_id = $1 OR c.peer_staff_id = $1
                     OR EXISTS (SELECT 1 FROM connect_schema.participants mp WHERE mp.conversation_id = c.id AND mp.participant_type = 'staff' AND mp.participant_id = $1 AND mp.left_at IS NULL)
                     OR (c.peer_staff_id IS NULL AND EXISTS (SELECT 1 FROM connect_schema.customer_shares s WHERE s.customer_id = c.customer_id AND s.revoked_at IS NULL
                           AND (s.expires_at IS NULL OR s.expires_at > now())
                           AND ((s.grantee_type = 'user' AND s.grantee_id = $1::uuid) OR (s.grantee_type = 'unit' AND s.grantee_id = ANY($2::uuid[])))))))
               -- Nhóm khách: chỉ nhóm mình đang là thành viên (kể cả nhóm đã giải tán, để đọc lại lịch sử).
               OR (c.kind = 'group'
                   AND EXISTS (SELECT 1 FROM connect_schema.participants gp WHERE gp.conversation_id = c.id AND gp.participant_type = 'staff' AND gp.participant_id = $1 AND gp.left_at IS NULL))
              )
        ORDER BY coalesce(c.last_message_at, c.created_at) DESC LIMIT ${CONNECT_CHAT_LIST_LIMIT}`,
      [p.userId, unitChain],
    );
    return this.toConversations(p, db, result.rows);
  }

  /**
   * "Đánh dấu đã đọc tất cả" của nhân viên: các hội thoại khách hiện trong DANH SÁCH CHAT của chính người đó (`chatList`: khách mình phụ trách / được giao / là thành viên,
   * hội thoại 1-1 riêng) cộng các nhóm khách mình là thành viên. Chỉ đổi mốc đã đọc của chính người gọi.
   */
  async readAll(p: StaffPrincipal): Promise<{ count: number }> {
    const ids = (await this.chatList(p)).map((c) => c.id);
    const db = await this.databases.pool(p.tenantId);
    const groups = await db.query<{ id: string }>(
      `SELECT c.id FROM connect_schema.conversations c JOIN connect_schema.participants gp ON gp.conversation_id = c.id AND gp.participant_type = 'staff' AND gp.participant_id = $1 AND gp.left_at IS NULL
        WHERE c.kind = 'group' ORDER BY coalesce(c.last_message_at, c.created_at) DESC LIMIT ${CONNECT_CHAT_LIST_LIMIT}`,
      [p.userId],
    );
    return this.chat.readAll(p.tenantId, this.viewerOf(p), [...new Set([...ids, ...groups.rows.map((row) => row.id)])]);
  }

  viewerOf(p: StaffPrincipal): Viewer {
    return { type: 'staff', id: p.userId, name: p.displayName, groupAdmin: staffCan(p, CONNECT_PERMISSIONS.groupManage), scope: this.scopeActor(p), recallLate: staffCan(p, CONNECT_MESSAGE_PERMISSIONS.recallLate) };
  }

  /** Cổng vào lõi chat cho nhân viên: tính năng bật + quyền xem hộp thư; hội thoại cụ thể do `chat.access` kiểm (nhóm: thành viên hoặc quản lý nhóm). */
  async chatFor(p: StaffPrincipal): Promise<{ tenantId: string; viewer: Viewer; chat: ConnectChat }> {
    await this.requireAccess(p);
    return { tenantId: p.tenantId, viewer: this.viewerOf(p), chat: this.chat };
  }

  private async toConversations(p: StaffPrincipal, db: store.Db, rows: ConversationListRow[]): Promise<StaffConversation[]> {
    const base = new Map((await this.chat.conversationViews(p.tenantId, this.viewerOf(p), rows.map((row) => row.id))).map((view) => [view.id, view]));
    const labels = await store.labelsOf(db, rows.map((row) => row.id));
    const names = await store.staffNames(db, rows.map((row) => row.assigned_user_id).filter((id): id is string => Boolean(id)));
    const reach = await store.reachOf(db, rows.map((row) => row.customer_id).filter((id): id is string => Boolean(id)));
    const passwords = await store.passwordAccounts(db, rows.map((row) => row.customer_id ?? ''));
    const out: StaffConversation[] = [];
    for (const row of rows) {
      const view = base.get(row.id);
      if (!view) continue;
      const customer: StaffCustomer | null = row.customer_id
        ? store.staffCustomerDto({ id: row.customer_id, display_name: row.customer_name ?? 'Khách', status: (row.customer_status as StaffCustomer['status']) ?? 'active', created_at: row.customer_created_at ?? row.created_at, last_seen_at: row.customer_last_seen ?? null, phone: row.phone, phone_verified: row.phone_verified, verification: row.customer_verification as 'guest' | 'verified' | null, joined_at: row.customer_joined_at, reach: reach.get(row.customer_id), share_level: row.peer_staff_id ? 'private' : row.customer_share_level, owner_user_id: row.assigned_user_id, owner_name: row.assigned_user_id ? (names.get(row.assigned_user_id) ?? null) : null, can_share: row.peer_staff_id ? false : this.canShareCustomer(p, row.assigned_user_id), has_password: passwords.has(row.customer_id) })
        : null;
      out.push({ ...view, status: row.status, customer, assignedUserId: row.assigned_user_id, assignedName: row.assigned_user_id ? (names.get(row.assigned_user_id) ?? null) : null, labels: labels.get(row.id) ?? [] });
    }
    return out;
  }

  async conversation(p: StaffPrincipal, id: string): Promise<StaffConversation> {
    return this.buildConversation(p, await this.conversationFor(p, id));
  }

  /** Dựng DTO hội thoại SAU khi đã kiểm quyền (sau khi chuyển phụ trách, người vừa chuyển vẫn nhận kết quả của thao tác). */
  private async buildConversation(p: StaffPrincipal, conversation: store.ConversationRow): Promise<StaffConversation> {
    const db = await this.databases.pool(p.tenantId);
    const result = await db.query<ConversationListRow>(
      `SELECT c.id, c.kind, c.title, c.customer_id, c.status, c.assigned_user_id, c.last_message_at, c.last_message_preview, c.created_at,
              ca.display_name AS customer_name, ca.status AS customer_status, ca.created_at AS customer_created_at, ca.last_seen_at AS customer_last_seen,
              ip.subject AS phone, (ip.verified_at IS NOT NULL) AS phone_verified, ca.verification AS customer_verification, ca.joined_at AS customer_joined_at, ca.share_level AS customer_share_level, 0 AS unread
         FROM connect_schema.conversations c ${store.CUSTOMER_JOIN} WHERE c.id = $1`,
      [conversation.id],
    );
    const found = (await this.toConversations(p, db, result.rows))[0];
    if (found) return found;
    // Hội thoại bị chính nhân viên ẩn khỏi danh sách: vẫn trả được chi tiết khi mở trực tiếp.
    await db.query(`UPDATE connect_schema.conversation_prefs SET hidden_at = NULL WHERE conversation_id = $1 AND participant_type = 'staff' AND participant_id = $2`, [conversation.id, p.userId]);
    return (await this.toConversations(p, db, result.rows))[0];
  }

  /* ---------------------- Phân công, trạng thái, nhãn, ghi chú ---------------------- */

  /** "Chuyển phụ trách": người phụ trách hiện tại, người quản lý hộp thư hoặc người xem tất cả. */
  async assign(p: StaffPrincipal, id: string, assigneeUserId: unknown): Promise<StaffConversation> {
    await this.requireAccess(p);
    const conversation = await this.conversationFor(p, id, 'write');
    if (!this.canShareCustomer(p, conversation.assigned_user_id) && !(conversation.assigned_user_id === null && staffCan(p, CONNECT_PERMISSIONS.inboxShared))) throw new ForbiddenException('Chỉ người phụ trách hoặc người quản lý hộp thư mới chuyển phụ trách được.');
    if (conversation.kind !== 'direct') throw new ConflictException('Chỉ phân công được hội thoại riêng với khách.');
    const target = assigneeUserId === null || assigneeUserId === undefined || assigneeUserId === '' ? null : requireUuid(assigneeUserId, 'Mã nhân viên');
    await this.databases.transaction(p.tenantId, async (db) => {
      if (target && !(await store.activeStaffIds(db, [target])).has(target)) throw new BadRequestException('Nhân viên được phân công không tồn tại hoặc đã ngừng hoạt động.');
      const { previous } = await store.assignConversation(db, conversation.id, target, p.userId);
      if (previous === target) return;
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'conversation.assign', targetType: 'conversation', targetId: conversation.id, detail: { from: previous, to: target } });
      const customer = conversation.customer_id ? await db.query<{ display_name: string }>(`SELECT display_name FROM connect_schema.customer_accounts WHERE id = $1`, [conversation.customer_id]) : null;
      await writeAssigned(db, p.tenantId, {
        conversationId: conversation.id, customerName: customer?.rows[0]?.display_name ?? 'Khách', assigneeUserId: target, previousUserId: previous, actorUserId: p.userId, actorName: p.displayName,
        deepLink: `/connect/${conversation.id}`,
      });
      await writeChanged(db, p.tenantId, { conversationId: conversation.id, change: 'assignment', actorType: 'staff', actorId: p.userId, customerRecipientIds: [] });
    });
    return this.buildConversation(p, conversation);
  }

  /** Đổi trạng thái ("Xong" = `resolved`): người quản lý hộp thư, hoặc chính người phụ trách hội thoại. Khách nhắn lại thì tự về `open` (xem `touchConversationLast`). */
  async setStatus(p: StaffPrincipal, id: string, status: unknown): Promise<StaffConversation> {
    await this.requireAccess(p);
    const conversation = await this.conversationFor(p, id, 'write');
    if (!staffCan(p, CONNECT_PERMISSIONS.inboxManage) && !(conversation.assigned_user_id && conversation.assigned_user_id === p.userId)) throw new ForbiddenException('Chỉ người phụ trách hoặc người quản lý hộp thư mới đổi được trạng thái.');
    if (typeof status !== 'string' || !(STATUSES as readonly string[]).includes(status)) throw new BadRequestException('Trạng thái không hợp lệ.');
    await this.databases.transaction(p.tenantId, async (db) => {
      await store.setConversationStatus(db, conversation.id, status as ConversationStatus);
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'conversation.status', targetType: 'conversation', targetId: conversation.id, detail: { from: conversation.status, to: status } });
      await writeChanged(db, p.tenantId, { conversationId: conversation.id, change: 'conversation', actorType: 'staff', actorId: p.userId, customerRecipientIds: [] });
    });
    return this.conversation(p, conversation.id);
  }

  async labels(p: StaffPrincipal): Promise<ConnectLabel[]> {
    await this.requireAccess(p);
    return store.listLabels(await this.databases.pool(p.tenantId));
  }

  async createLabel(p: StaffPrincipal, body: { name?: unknown; color?: unknown }): Promise<ConnectLabel> {
    await this.require(p, CONNECT_PERMISSIONS.inboxManage);
    const name = cleanDisplayName(body?.name, 40);
    if (!name) throw new BadRequestException('Tên nhãn không được trống.');
    const color = typeof body?.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(body.color) ? body.color : '#64748b';
    return store.insertLabel(await this.databases.pool(p.tenantId), name, color, p.userId);
  }

  async deleteLabel(p: StaffPrincipal, id: string): Promise<void> {
    await this.require(p, CONNECT_PERMISSIONS.inboxManage);
    await store.deleteLabel(await this.databases.pool(p.tenantId), requireUuid(id, 'Mã nhãn'));
  }

  async setLabels(p: StaffPrincipal, id: string, labelIds: unknown): Promise<StaffConversation> {
    await this.require(p, CONNECT_PERMISSIONS.inboxManage);
    const conversation = await this.conversationFor(p, id, 'write');
    const ids = Array.isArray(labelIds) ? labelIds.map((value) => requireUuid(value, 'Mã nhãn')) : [];
    if (ids.length > 20) throw new BadRequestException('Tối đa 20 nhãn cho một hội thoại.');
    await this.databases.transaction(p.tenantId, async (db) => {
      await store.setConversationLabels(db, conversation.id, ids);
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'conversation.labels', targetType: 'conversation', targetId: conversation.id, detail: { labelIds: ids } });
    });
    return this.conversation(p, conversation.id);
  }

  async notes(p: StaffPrincipal, id: string): Promise<InternalNote[]> {
    await this.require(p, CONNECT_PERMISSIONS.inboxManage);
    const conversation = await this.conversationFor(p, id);
    return store.listNotes(await this.databases.pool(p.tenantId), conversation.id);
  }

  async addNote(p: StaffPrincipal, id: string, body: unknown): Promise<InternalNote> {
    await this.require(p, CONNECT_PERMISSIONS.inboxManage);
    const conversation = await this.conversationFor(p, id, 'write');
    const text = cleanMessageText(body);
    if (!text) throw new BadRequestException('Ghi chú trống.');
    return store.addNote(await this.databases.pool(p.tenantId), { conversationId: conversation.id, authorUserId: p.userId, authorName: p.displayName, body: text });
  }

  async assignments(p: StaffPrincipal, id: string): Promise<AssignmentHistory[]> {
    await this.require(p, CONNECT_PERMISSIONS.inboxManage);
    const conversation = await this.conversationFor(p, id);
    const rows = await store.listAssignments(await this.databases.pool(p.tenantId), conversation.id);
    return rows.map((row) => ({ id: row.id, fromUserId: row.from_user_id, toUserId: row.to_user_id, byUserId: row.by_user_id, createdAt: store.iso(row.created_at) as string }));
  }

  /* ----------------------------------- Khách ----------------------------------- */

  /**
   * Danh bạ khách trong PHẠM VI của nhân viên (xem `ConnectScope`). Người có `connect.customer.message` tìm theo tên/số (từ 2 ký tự) thì thấy cả khách ngoài phạm vi để nhắn riêng
   * (tên, số và khả năng liên lạc; hội thoại chỉ mở được khi nhắn riêng).
   */
  async customers(p: StaffPrincipal, query: { q?: unknown }): Promise<StaffCustomer[]> {
    await this.requireAccess(p);
    const db = await this.databases.pool(p.tenantId);
    const text = typeof query.q === 'string' ? query.q.trim() : '';
    const like = text ? `%${escapeLike(text)}%` : null;
    const wide = staffCan(p, CONNECT_PERMISSIONS.customerMessage) && text.length >= 2;
    return this.customerRows(p, db, like, null, wide);
  }

  private async customerRows(p: StaffPrincipal, db: store.Db, like: string | null, ids: readonly string[] | null, wide = false): Promise<StaffCustomer[]> {
    const values: unknown[] = [like, ids ? [...ids] : null];
    const visible = wide ? 'true' : this.chat.scope.predicate(await this.scopeCtx(p), 'a', values);
    const result = await db.query(
      `SELECT a.id, a.display_name, a.status, a.created_at, a.last_seen_at, a.joined_at, a.share_level, ip.subject AS phone, (ip.verified_at IS NOT NULL) AS phone_verified, a.verification,
              (SELECT dc.assigned_user_id FROM connect_schema.conversations dc WHERE dc.kind = 'direct' AND dc.peer_staff_id IS NULL AND dc.customer_id = a.id LIMIT 1) AS owner_user_id
         FROM connect_schema.customer_accounts a
         LEFT JOIN connect_schema.customer_identities ip ON ip.account_id = a.id AND ip.provider = 'phone'
        WHERE a.status <> 'deleted' AND ($1::text IS NULL OR a.display_name ILIKE $1 OR ip.subject ILIKE $1) AND ($2::uuid[] IS NULL OR a.id = ANY($2::uuid[])) AND ${visible}
        ORDER BY a.display_name LIMIT 100`,
      values,
    );
    const rows = result.rows as Array<Parameters<typeof store.staffCustomerDto>[0] & { owner_user_id: string | null }>;
    const reach = await store.reachOf(db, rows.map((row) => row.id));
    const links = await store.linkStates(db, rows.map((row) => row.id));
    const passwords = await store.passwordAccounts(db, rows.map((row) => row.id));
    const names = await store.staffNames(db, rows.map((row) => row.owner_user_id).filter((id): id is string => Boolean(id)));
    // Tìm rộng (quyền nhắn riêng): khách NGOÀI phạm vi chỉ trả đủ để nhắn (id, tên hiển thị); không lộ người phụ trách, mức chia sẻ, số điện thoại hay khả năng liên lạc.
    const inScope = wide ? await this.chat.scope.visibleCustomerIds(db, await this.scopeCtx(p), rows.map((row) => row.id)) : null;
    return rows.map((row) => {
      if (inScope && !inScope.has(row.id)) {
        return store.staffCustomerDto({ id: row.id, display_name: row.display_name, status: row.status, created_at: row.created_at, last_seen_at: null, phone: null, phone_verified: false, verification: row.verification, joined_at: row.joined_at, share_level: 'private', owner_user_id: null, owner_name: null, can_share: false });
      }
      return store.staffCustomerDto({ ...row, reach: reach.get(row.id), link: links.get(row.id), owner_name: row.owner_user_id ? (names.get(row.owner_user_id) ?? null) : null, can_share: this.canShareCustomer(p, row.owner_user_id), has_password: passwords.has(row.id) });
    });
  }

  /**
   * "Nhắn tin" / "Nhắn riêng": mở (hoặc tạo) hội thoại riêng với khách, MỘT lời gọi. Khách trong phạm vi thì mở thẳng. Ngoài phạm vi thì chỉ mở được khi:
   * có quyền `connect.customer.message`, hoặc cùng là thành viên một nhóm có khách đó và công ty cho phép nhắn riêng từ nhóm (mặc định bật). Hai trường hợp sau thêm nhân viên làm
   * THÀNH VIÊN hội thoại, báo cho người phụ trách và ghi nhật ký; ngoài ra không có đường nào khác.
   */
  async openDirect(p: StaffPrincipal, customerId: string): Promise<StaffConversation> {
    await this.requireAccess(p);
    const id = requireUuid(customerId, 'Mã khách');
    const settings = await this.chat.scope.settings(await this.databases.pool(p.tenantId));
    const ctx = await this.scopeCtx(p);
    const conversationId = await this.databases.transaction(p.tenantId, async (db) => {
      const account = await store.accountById(db, id);
      if (!account || account.status === 'deleted') throw new NotFoundException('Không tìm thấy khách.');
      if (account.status !== 'active') throw new ConflictException('Khách đã bị chặn hoặc đã rời, không thể nhắn tin.');
      const inScope = await this.chat.scope.canSee(db, ctx, id);
      let via: 'scope' | 'permission' | 'group' = 'scope';
      if (!inScope) {
        if (staffCan(p, CONNECT_PERMISSIONS.customerMessage)) via = 'permission';
        else if (settings.allowGroupDm && (await this.sharesGroup(db, p.userId, id))) via = 'group';
        else throw new NotFoundException('Không tìm thấy khách.');
      }
      if (via === 'scope') {
        const direct = await store.ensureDirectConversation(db, id, p.userId);
        if (direct.created) await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'conversation.open', targetType: 'conversation', targetId: direct.id });
        return direct.id;
      }
      // Nhắn riêng ngoài phạm vi (cùng nhóm / quyền connect.customer.message): tạo hội thoại 1-1 RIÊNG của (nhân viên, khách), KHÔNG vào hội thoại chính nên không đọc được lịch sử
      // của người phụ trách. Người phụ trách chỉ được BÁO (không thấy nội dung) và có nhật ký.
      const main = await store.ensureDirectConversation(db, id, null);
      const priv = await store.ensurePrivateDirect(db, id, p.userId);
      if (priv.created) {
        await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'conversation.dm', targetType: 'conversation', targetId: priv.id, detail: { via } });
        const owner = (await store.conversationById(db, main.id))?.assigned_user_id ?? null;
        if (settings.notifyOwnerOnDm && owner && owner !== p.userId) {
          await writeAccessGranted(db, p.tenantId, { conversationId: main.id, customerName: account.display_name, kind: 'dm', actorUserId: p.userId, actorName: p.displayName, note: null, recipientUserIds: [owner], deepLink: `/connect/${main.id}` });
        }
      }
      return priv.id;
    });
    return this.conversation(p, conversationId);
  }

  private async sharesGroup(db: store.Db, userId: string, customerId: string): Promise<boolean> {
    const result = await db.query(
      `SELECT 1 FROM connect_schema.participants s
         JOIN connect_schema.participants c ON c.conversation_id = s.conversation_id AND c.participant_type = 'customer' AND c.participant_id = $2 AND c.left_at IS NULL
         JOIN connect_schema.conversations g ON g.id = s.conversation_id AND g.kind = 'group' AND g.dissolved_at IS NULL
        WHERE s.participant_type = 'staff' AND s.participant_id = $1 AND s.left_at IS NULL LIMIT 1`,
      [userId, customerId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  /**
   * Hạn của link cá nhân / link vào lại: `requested` (giờ, `expiresInHours` của bên gọi) hợp lệ thì được ưu tiên, chặn trần 90 ngày; không truyền / không hợp lệ thì theo
   * "Hạn link mời" của công ty (mặc định không hết hạn).
   */
  private async personalLinkExpiry(db: Pick<store.Db, 'query'>, requested?: unknown): Promise<Date> {
    const hours = requested === undefined || requested === null ? NaN : Math.floor(Number(requested));
    if (Number.isFinite(hours) && hours > 0) return store.inviteLinkExpiresAt(Math.min(hours, INVITE_MAX_HOURS));
    return store.inviteLinkExpiresAt((await this.chat.scope.settings(db as store.Db)).inviteExpiryHours);
  }

  private async assertCustomerSlot(tenantId: string): Promise<void> {
    try {
      await this.limits.assertWithin(tenantId, CONNECT_LIMIT_CUSTOMERS, 1);
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 402) throw new ForbiddenException('Công ty đã đạt số khách tối đa.');
      throw error;
    }
  }

  /**
   * Tạo khách TRƯỚC khi khách vào ("chờ tham gia"): tài khoản + hội thoại riêng + link cá nhân (gắn với tài khoản). Nhân viên có thể viết sẵn tin đầu tiên và thêm vào nhóm.
   * Khách chỉ thấy tin sau khi mở link (chưa có phiên thì không đọc được gì). Mã gốc của link chỉ trả đúng một lần ở đây.
   */
  async createCustomer(p: StaffPrincipal, body: CreateCustomerBody, tenantCode: string, options: { readonly anonymous?: boolean } = {}): Promise<CreateCustomerResponse & { readonly messageSent: boolean }> {
    await this.require(p, CONNECT_PERMISSIONS.inviteManage);
    const name = cleanDisplayName(body?.displayName, 80);
    if (!name) throw new BadRequestException('Vui lòng nhập tên khách.');
    const phoneRaw = body?.phone;
    const phone = phoneRaw ? normalizePhone(phoneRaw) : null;
    if (phoneRaw && !phone) throw new BadRequestException('Số điện thoại của khách không hợp lệ.');
    const expiresAt = await this.personalLinkExpiry(await this.databases.pool(p.tenantId), body?.expiresInHours);
    const assignee = body?.assignedUserId ? requireUuid(body.assignedUserId, 'Mã nhân viên') : p.userId;
    const groupIds = [...new Set(Array.isArray(body?.groupIds) ? body.groupIds.map((x) => requireUuid(x, 'Mã nhóm')) : [])];
    const firstMessage = typeof body?.firstMessage === 'string' ? cleanMessageText(body.firstMessage, 4000) : '';
    await this.assertCustomerSlot(p.tenantId);
    const code = randomToken(24);
    const created = await this.databases.transaction(p.tenantId, async (db) => {
      if (!(await store.activeStaffIds(db, [assignee])).has(assignee)) throw new BadRequestException('Nhân viên phụ trách không tồn tại hoặc đã ngừng hoạt động.');
      // Hai người mời cùng một số cùng lúc: khoá theo số để chỉ một khách được tạo (số là duy nhất trong tenant).
      if (phone) await db.query(`SELECT pg_advisory_xact_lock(hashtext('connect-phone:' || $1))`, [phone]);
      if (phone && (await store.findAccountByIdentity(db, 'phone', phone))) throw new ConflictException('Số điện thoại này đã có trong danh sách khách. Hãy mở khách đó để nhắn tin.');
      const groups: store.ConversationRow[] = [];
      for (const groupId of groupIds) {
        const group = await store.conversationById(db, groupId);
        if (!group || group.kind !== 'group' || group.dissolved_at) throw new NotFoundException('Không tìm thấy nhóm.');
        if (!(await store.isParticipant(db, groupId, 'staff', p.userId))) throw new NotFoundException('Không tìm thấy nhóm.');
        groups.push(group);
      }
      const account = await store.insertAccount(db, { tenantId: p.tenantId, displayName: name, invitationId: null, identityId: null, verification: 'guest', pending: true, createdByUserId: p.userId });
      if (phone) await store.upsertIdentity(db, { accountId: account.id, tenantId: p.tenantId, provider: 'phone', subject: phone, verified: false });
      const direct = await store.ensureDirectConversation(db, account.id, assignee);
      const invitation = await store.insertInvitation(db, {
        tenantId: p.tenantId, kind: 'tenant', codeHash: sha256(code), codeHint: code.slice(-4), label: name, assignedUserId: assignee, groupConversationId: null,
        // Mời chỉ bằng SĐT (không biết tên): lời mời không điền sẵn tên, khách tự nhập tên lúc vào (tên tạm của khách là số điện thoại).
        expiresAt, maxUses: null, createdBy: p.userId, inviteeName: options.anonymous ? null : name, inviteePhone: phone, shared: false, accountId: account.id,
      });
      await db.query(`UPDATE connect_schema.customer_accounts SET created_via_invitation_id = $2 WHERE id = $1`, [account.id, invitation.id]);
      for (const group of groups) {
        await store.addParticipant(db, group.id, 'customer', account.id);
        await writeChanged(db, p.tenantId, { conversationId: group.id, change: 'members', actorType: 'staff', actorId: p.userId, customerRecipientIds: [account.id] });
        await writeNotice(db, p.tenantId, { conversationId: group.id, kind: 'added', actorName: p.displayName, groupTitle: group.title, text: `${p.displayName} đã thêm bạn vào nhóm "${group.title ?? 'trao đổi'}"`, customerRecipientIds: [account.id] });
      }
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'customer.precreate', targetType: 'customer', targetId: account.id, detail: { invitationId: invitation.id, groups: groupIds.length } });
      return { accountId: account.id, conversationId: direct.id, shortCode: invitation.short_code };
    });
    let messageSent = true;
    if (firstMessage) {
      try {
        await this.chat.send(p.tenantId, this.viewerOf(p), created.conversationId, { body: firstMessage });
      } catch {
        messageSent = false;
      }
    }
    const [customer] = await this.customerRows(p, await this.databases.pool(p.tenantId), null, [created.accountId], true);
    return { customer, conversationId: created.conversationId, code, path: `/${tenantCode}/moi/${code}`, shortCode: created.shortCode, expiresAt: expiresAt.toISOString(), messageSent };
  }

  /**
   * "Mời khách nhanh" từ khung chat của nhân viên: SĐT (và/hoặc tên) → khách "chờ tham gia" do chính người mời phụ trách + link cá nhân (dùng 1 lần). Khách mở link
   * (app hoặc trình duyệt) và bấm Bắt đầu, hoặc xác minh đúng số này, là vào ĐÚNG hội thoại đó → hiện ngay trong danh sách chat của người mời.
   * SĐT đã là khách của công ty: không tạo trùng. Khách trong phạm vi của mình mà chưa vào → cấp link mới (link cũ hết hiệu lực); đã vào → chỉ mở trò chuyện;
   * chưa ai phụ trách → người mời thành người phụ trách. Khách ngoài phạm vi → 409 (không mở được hội thoại của người khác).
   * Zalo OA đã cấu hình mẫu lời mời và có SĐT → TỰ GỬI lời mời qua Zalo (ZNS); không thì `zalo: 'off'` và giao diện đưa link/QR để nhân viên tự gửi. Cùng một giao diện cho cả hai.
   */
  async quickInvite(p: StaffPrincipal, body: QuickInviteBody, tenantCode: string): Promise<QuickInviteResponse> {
    await this.require(p, CONNECT_PERMISSIONS.inviteManage);
    const phoneRaw = typeof body?.phone === 'string' ? body.phone.trim() : '';
    const phone = phoneRaw ? normalizePhone(phoneRaw) : null;
    if (phoneRaw && !phone) throw new BadRequestException('Số điện thoại không hợp lệ.');
    const name = cleanDisplayName(body?.displayName, 80);
    if (!phone && !name) throw new BadRequestException('Nhập số điện thoại hoặc tên khách.');
    const db = await this.databases.pool(p.tenantId);
    const existing = phone ? await store.findAccountByIdentity(db, 'phone', phone) : null;
    if (existing && phone) return this.reinvite(p, existing.id, phone, tenantCode);
    let created: CreateCustomerResponse;
    try {
      created = await this.createCustomer(p, { displayName: name || localPhoneLabel(phone as string), ...(phone ? { phone } : {}) }, tenantCode, { anonymous: !name });
    } catch (error) {
      // Vừa có người khác mời đúng số này (cùng lúc): xử lý như số đã có.
      const again = phone && error instanceof ConflictException ? await store.findAccountByIdentity(db, 'phone', phone) : null;
      if (again && phone) return this.reinvite(p, again.id, phone, tenantCode);
      throw error;
    }
    const zalo = phone ? await this.autoZalo(p, created.customer.id, phone, created.customer.displayName, created.path, !name) : 'off';
    await this.databases.transaction(p.tenantId, (tx) => store.audit(tx, { actorType: 'staff', actorId: p.userId, action: 'customer.quick-invite', targetType: 'customer', targetId: created.customer.id, detail: { outcome: 'created', zalo } }));
    return { outcome: 'created', conversationId: created.conversationId, conversation: await this.conversation(p, created.conversationId), path: created.path, shortCode: created.shortCode ?? null, expiresAt: created.expiresAt ?? null, zalo };
  }

  /** SĐT đã là khách: mở lại / cấp link mới (xem `quickInvite`). */
  private async reinvite(p: StaffPrincipal, customerId: string, phone: string, tenantCode: string): Promise<QuickInviteResponse> {
    const db = await this.databases.pool(p.tenantId);
    const account = await store.accountById(db, customerId);
    if (!account || account.status === 'deleted') throw new NotFoundException('Không tìm thấy khách.');
    if (account.status !== 'active') throw new ConflictException('Khách có số này đã bị chặn hoặc đã rời kênh chat.');
    if (!(await this.chat.scope.canSee(db, await this.scopeCtx(p), customerId))) {
      throw new ConflictException('Số này đã là khách của công ty, do đồng nghiệp khác phụ trách. Nhờ người phụ trách giao trao đổi cho bạn.');
    }
    // Khách chưa ai phụ trách (vào bằng QR công ty): người mời nhận luôn.
    const conversationId = await this.databases.transaction(p.tenantId, async (tx) => {
      const direct = await store.ensureDirectConversation(tx, customerId, p.userId);
      const row = await store.conversationById(tx, direct.id);
      if (row && !row.assigned_user_id && !direct.created) {
        await store.assignConversation(tx, direct.id, p.userId, p.userId);
        await store.audit(tx, { actorType: 'staff', actorId: p.userId, action: 'conversation.assign', targetType: 'conversation', targetId: direct.id, detail: { from: null, to: p.userId, via: 'quick-invite' } });
        await writeChanged(tx, p.tenantId, { conversationId: direct.id, change: 'assignment', actorType: 'staff', actorId: p.userId, customerRecipientIds: [] });
      }
      return direct.id;
    });
    // Chưa vào lần nào (khách vãng lai chờ tham gia): cấp link mới. Đã vào: mở trò chuyện là nhắn được, kèm "link vào lại" dùng một lần (khách mất phiên/đổi máy
    // vẫn vào lại ĐÚNG tài khoản cũ); link này KHÔNG tự gửi Zalo (nhân viên chỉ gõ số để mở trò chuyện thì khách không bị nhắn), nhân viên tự đưa QR/link khi cần.
    let path: string | null = null;
    let shortCode: string | null = null;
    let expiresAt: string | null = null;
    let zalo: QuickInviteZalo = 'off';
    let outcome: QuickInviteResponse['outcome'];
    if (account.verification === 'guest' && !account.joined_at) {
      const link = await this.resendLink(p, customerId, tenantCode);
      path = link.path;
      shortCode = link.shortCode ?? null;
      expiresAt = link.expiresAt ?? null;
      zalo = await this.autoZalo(p, customerId, phone, account.display_name, path, false);
      outcome = 'relinked';
    } else {
      const link = await this.reentryLink(p, customerId, tenantCode);
      path = link.path;
      shortCode = link.shortCode ?? null;
      expiresAt = link.expiresAt;
      outcome = 'reentry';
    }
    await this.databases.transaction(p.tenantId, (tx) => store.audit(tx, { actorType: 'staff', actorId: p.userId, action: 'customer.quick-invite', targetType: 'customer', targetId: customerId, detail: { outcome, zalo } }));
    return { outcome, conversationId, conversation: await this.conversation(p, conversationId), path, shortCode, expiresAt, zalo };
  }

  /**
   * Gửi lời mời qua Zalo OA (ZNS) NGAY khi OA đã cấu hình mẫu lời mời; chưa cấu hình thì `off` (không lỗi). Lỗi Zalo không làm hỏng lời mời: link vẫn còn để gửi cách khác.
   * Tên trong tin là tên nhân viên nhập; mời chỉ bằng số thì dùng "anh/chị".
   */
  private async autoZalo(p: StaffPrincipal, customerId: string, phone: string, name: string, path: string, anonymous: boolean): Promise<QuickInviteZalo> {
    if (!this.zalo || !this.portalOrigin) return 'off';
    if (!(await this.zalo.noticeReady('invite').catch(() => false))) return 'off';
    const db = await this.databases.pool(p.tenantId);
    const recent = await db.query(`SELECT 1 FROM connect_schema.customer_accounts WHERE id = $1 AND zalo_invited_at > now() - interval '5 minutes'`, [customerId]);
    if (recent.rowCount) return 'failed';
    try {
      await this.zalo.sendInvite({ phoneE164: phone, name: anonymous ? 'anh/chị' : name, link: `${this.portalOrigin}${path}`, trackingId: randomUUID() });
    } catch {
      return 'failed';
    }
    await db.query(`UPDATE connect_schema.customer_accounts SET zalo_invited_at = now() WHERE id = $1`, [customerId]);
    return 'sent';
  }

  /**
   * "Gửi qua Zalo": cấp link cá nhân mới và gửi cho SỐ ĐIỆN THOẠI đã biết của khách bằng mẫu ZNS lời mời (chỉ khi OA đã cấu hình và đã nhập mẫu). Mỗi khách tối đa một
   * lần mỗi 5 phút. Lỗi Zalo không làm mất link: link mới vẫn được trả để nhân viên gửi cách khác.
   */
  async sendLinkViaZalo(p: StaffPrincipal, customerId: string, tenantCode: string): Promise<{ sent: boolean; code: string; path: string; reason?: string }> {
    await this.require(p, CONNECT_PERMISSIONS.inviteManage);
    if (!this.zalo || !this.portalOrigin) throw new ConflictException('Chưa bật gửi qua Zalo.');
    if (!(await this.zalo.noticeReady('invite'))) throw new ConflictException('Zalo OA chưa cấu hình mẫu lời mời.');
    const id = requireUuid(customerId, 'Mã khách');
    const db = await this.databases.pool(p.tenantId);
    await this.assertCustomerVisible(p, db, id);
    const account = await store.accountById(db, id);
    const phone = await store.accountPhone(db, id);
    if (!account || !phone) throw new ConflictException('Khách chưa có số điện thoại.');
    const recent = await db.query(`SELECT 1 FROM connect_schema.customer_accounts WHERE id = $1 AND zalo_invited_at > now() - interval '5 minutes'`, [id]);
    if (recent.rowCount) throw new HttpException({ statusCode: 429, message: 'Vừa gửi qua Zalo, vui lòng chờ vài phút.' }, 429);
    const link = await this.resendLink(p, id, tenantCode);
    try {
      await this.zalo.sendInvite({ phoneE164: phone, name: account.display_name, link: `${this.portalOrigin}${link.path}`, trackingId: randomUUID() });
    } catch {
      return { sent: false, ...link, reason: 'Zalo chưa gửi được. Hãy gửi link bằng cách khác.' };
    }
    await db.query(`UPDATE connect_schema.customer_accounts SET zalo_invited_at = now() WHERE id = $1`, [id]);
    await this.databases.transaction(p.tenantId, (tx) => store.audit(tx, { actorType: 'staff', actorId: p.userId, action: 'customer.zalo-invite', targetType: 'customer', targetId: id }));
    return { sent: true, ...link };
  }

  /**
   * "Gửi lại link": cấp link cá nhân MỚI cho khách vãng lai (thu hồi link cũ). Khách đã xác minh số thì tự đăng nhập bằng số, không dùng link gắn tài khoản
   * (link gắn tài khoản tương đương chìa khoá vào lịch sử trò chuyện).
   */
  async resendLink(p: StaffPrincipal, customerId: string, tenantCode: string): Promise<ResendLinkResponse> {
    await this.require(p, CONNECT_PERMISSIONS.inviteManage);
    const id = requireUuid(customerId, 'Mã khách');
    const code = randomToken(24);
    const expiresAt = await this.personalLinkExpiry(await this.databases.pool(p.tenantId));
    const shortCode = await this.databases.transaction(p.tenantId, async (db) => {
      const account = await store.accountById(db, id);
      if (!account || account.status === 'deleted') throw new NotFoundException('Không tìm thấy khách.');
      if (account.status !== 'active') throw new ConflictException('Khách đã bị chặn hoặc đã rời.');
      await this.assertCustomerVisible(p, db, id);
      if (account.verification !== 'guest') throw new ConflictException('Khách đã xác minh số điện thoại nên tự đăng nhập bằng số, không cần link.');
      const direct = await store.ensureDirectConversation(db, id, p.userId);
      const conversation = await store.conversationById(db, direct.id);
      const phone = await store.accountPhone(db, id);
      // Khách mời chỉ bằng SĐT (lời mời trước không điền tên): link mới cũng không điền tên để khách tự nhập tên lúc vào.
      const previous = await db.query<{ invitee_name: string | null }>(`SELECT invitee_name FROM connect_schema.customer_invitations WHERE account_id = $1 ORDER BY created_at DESC LIMIT 1`, [id]);
      const anonymous = previous.rows[0] !== undefined && previous.rows[0].invitee_name === null && !account.joined_at;
      await store.revokeAccountInvitations(db, id);
      const invitation = await store.insertInvitation(db, {
        tenantId: p.tenantId, kind: 'tenant', codeHash: sha256(code), codeHint: code.slice(-4), label: account.display_name, assignedUserId: conversation?.assigned_user_id ?? null, groupConversationId: null,
        expiresAt, maxUses: null, createdBy: p.userId, inviteeName: anonymous ? null : account.display_name, inviteePhone: phone || null, shared: false, accountId: id,
      });
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'customer.resend-link', targetType: 'customer', targetId: id, detail: { invitationId: invitation.id } });
      return invitation.short_code;
    });
    return { code, path: `/${tenantCode}/moi/${code}`, shortCode, expiresAt: expiresAt.toISOString() };
  }

  /**
   * "Cấp lại link vào": khách ĐÃ vào (mất phiên, đổi máy, mất link cũ) nhận link/QR dùng MỘT lần, hạn theo "Hạn link mời" (mặc định không hết hạn), đưa thiết bị vào lại ĐÚNG tài khoản cũ (không tạo
   * tài khoản trùng), kể cả khách đã xác minh số. Cấp link mới thì link cũ chưa dùng hết hiệu lực. Ai được: người dùng Khách hàng thấy khách này theo đúng phạm vi của chat
   * (phụ trách, được giao, thành viên, người quản lý hộp thư...). Ghi nhật ký. `sendZalo`: gửi luôn qua Zalo OA (ZNS mẫu lời mời) khi đã cấu hình và khách có số.
   */
  async reentryLink(p: StaffPrincipal, customerId: string, tenantCode: string, options: { sendZalo?: boolean } = {}): Promise<ReentryLinkResponse> {
    await this.requireAccess(p);
    const id = requireUuid(customerId, 'Mã khách');
    const code = randomToken(24);
    const expiresAt = await this.personalLinkExpiry(await this.databases.pool(p.tenantId));
    const account = await this.databases.transaction(p.tenantId, async (db) => {
      const row = await store.accountById(db, id);
      if (!row || row.status === 'deleted') throw new NotFoundException('Không tìm thấy khách.');
      await this.assertCustomerVisible(p, db, id);
      if (row.status !== 'active') throw new ConflictException('Khách đã bị chặn hoặc đã rời, không cấp lại link được.');
      const direct = await store.ensureDirectConversation(db, id, null);
      const conversation = await store.conversationById(db, direct.id);
      // Link mới thay link cũ: mọi lời mời gắn tài khoản này còn hiệu lực đều bị thu hồi.
      await store.revokeAccountInvitations(db, id);
      const invitation = await store.insertInvitation(db, {
        tenantId: p.tenantId, kind: 'tenant', codeHash: sha256(code), codeHint: code.slice(-4), label: row.display_name, assignedUserId: conversation?.assigned_user_id ?? null, groupConversationId: null,
        expiresAt, maxUses: 1, createdBy: p.userId, inviteeName: row.display_name, inviteePhone: (await store.accountPhone(db, id)) || null, shared: false, accountId: id,
      });
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'customer.reentry-link', targetType: 'customer', targetId: id, detail: { invitationId: invitation.id } });
      return { ...row, shortCode: invitation.short_code };
    });
    const path = `/${tenantCode}/moi/${code}`;
    let zalo: QuickInviteZalo = 'off';
    if (options.sendZalo) {
      const phone = await store.accountPhone(await this.databases.pool(p.tenantId), id);
      if (phone) zalo = await this.autoZalo(p, id, phone, account.display_name, path, false);
    }
    return { code, path, expiresAt: expiresAt.toISOString(), zalo, shortCode: account.shortCode };
  }

  /**
   * Khoá / mở khoá tài khoản khách ở doanh nghiệp (kiểm duyệt, quyền `connect.moderate`, NĐ 147/2024). Bắt nhập lý do; ghi nhật ký kiểm duyệt (ai, lúc nào, lý do).
   * Khoá: thu hồi MỌI phiên của khách ở doanh nghiệp này (kể cả thiết bị nhận đẩy), khách không vào / nhắn được nữa và thấy "Tài khoản đã bị khoá".
   */
  async setCustomerStatus(p: StaffPrincipal, customerId: string, status: unknown, reasonRaw?: unknown): Promise<void> {
    await this.require(p, CONNECT_PERMISSIONS.moderate);
    const id = requireUuid(customerId, 'Mã khách');
    if (status !== 'active' && status !== 'blocked') throw new BadRequestException('Trạng thái khách không hợp lệ.');
    const reason = moderationReason(reasonRaw);
    if (!reason) throw new BadRequestException(`Nhập lý do (tối thiểu ${CONNECT_MODERATION_REASON_MIN} ký tự).`);
    await this.databases.transaction(p.tenantId, async (db) => {
      await this.assertCustomerVisible(p, db, id);
      const current = (await db.query<{ status: string }>(`SELECT status FROM connect_schema.customer_accounts WHERE id = $1 FOR UPDATE`, [id])).rows[0]?.status;
      if (!current || current === 'deleted') throw new NotFoundException('Không tìm thấy khách.');
      if (current === status) return;
      if (status === 'active' && current !== 'blocked') throw new ConflictException('Tài khoản không ở trạng thái bị khoá.');
      await db.query(`UPDATE connect_schema.customer_accounts SET status = $2, updated_at = now() WHERE id = $1`, [id, status]);
      if (status === 'blocked') {
        await store.revokeAccountSessions(db, id);
        await db.query(`UPDATE connect_schema.customer_devices SET disabled_at = now() WHERE disabled_at IS NULL AND session_id IN (SELECT id FROM connect_schema.customer_sessions WHERE account_id = $1)`, [id]);
      }
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: status === 'blocked' ? 'customer.block' : 'customer.unblock', targetType: 'customer', targetId: id, detail: { reason, actorName: p.displayName, from: current } });
    });
  }

  /** Hội thoại nhân viên này được thấy (cùng luật phạm vi với khung chat); không thấy thì 404. Dùng cho kiểm duyệt. */
  async visibleConversation(p: StaffPrincipal, conversationId: string): Promise<store.ConversationRow> {
    return this.conversationFor(p, conversationId);
  }

  /* ----------------------------------- Nhóm ----------------------------------- */

  async createGroup(p: StaffPrincipal, body: { title?: unknown; staffUserIds?: unknown; customerIds?: unknown }): Promise<StaffConversation> {
    await this.require(p, CONNECT_PERMISSIONS.groupManage);
    const title = cleanDisplayName(body?.title, 120);
    if (!title) throw new BadRequestException('Tên nhóm không được trống.');
    const staffIds = [...new Set([p.userId, ...(Array.isArray(body?.staffUserIds) ? body.staffUserIds.map((x) => requireUuid(x, 'Mã nhân viên')) : [])])];
    const customerIds = [...new Set(Array.isArray(body?.customerIds) ? body.customerIds.map((x) => requireUuid(x, 'Mã khách')) : [])];
    if (staffIds.length + customerIds.length > 200) throw new BadRequestException('Nhóm tối đa 200 thành viên.');
    const id = await this.databases.transaction(p.tenantId, async (db) => {
      const valid = await store.activeStaffIds(db, staffIds);
      if (staffIds.some((sid) => !valid.has(sid))) throw new BadRequestException('Có nhân viên không tồn tại hoặc đã ngừng hoạt động.');
      await this.assertCustomersActive(db, customerIds);
      await this.assertCustomersReachable(p, db, customerIds);
      const groupId = await store.createGroup(db, { title, createdBy: p.userId });
      for (const sid of staffIds) await store.addParticipant(db, groupId, 'staff', sid, sid === p.userId ? 'owner' : 'member');
      for (const cid of customerIds) await store.addParticipant(db, groupId, 'customer', cid);
      // Lưu vết "được thêm bởi <nhân viên>" cho cây người mời (phần W3).
      await afterMembersAdded(db, { id: groupId, group_settings: {} }, [...staffIds.map((sid) => ({ type: 'staff' as const, id: sid })), ...customerIds.map((cid) => ({ type: 'customer' as const, id: cid }))], { kind: 'staff', id: p.userId }, { applyHideHistory: false });
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'group.create', targetType: 'conversation', targetId: groupId, detail: { staff: staffIds.length, customers: customerIds.length } });
      await writeChanged(db, p.tenantId, { conversationId: groupId, change: 'members', actorType: 'staff', actorId: p.userId, customerRecipientIds: customerIds });
      if (customerIds.length > 0) await writeNotice(db, p.tenantId, { conversationId: groupId, kind: 'added', actorName: p.displayName, groupTitle: title, text: `${p.displayName} đã thêm bạn vào nhóm "${title}"`, customerRecipientIds: customerIds });
      return groupId;
    });
    return this.conversation(p, id);
  }

  /** Chỉ thêm vào nhóm được khách trong phạm vi của mình (hoặc có quyền nhắn riêng toàn danh bạ). */
  private async assertCustomersReachable(p: StaffPrincipal, db: store.Db, ids: readonly string[]): Promise<void> {
    if (ids.length === 0 || staffCan(p, CONNECT_PERMISSIONS.customerMessage)) return;
    const visible = await this.chat.scope.visibleCustomerIds(db, await this.scopeCtx(p), ids);
    if (ids.some((id) => !visible.has(id))) throw new BadRequestException('Có khách không tồn tại, đã bị chặn hoặc ngoài phạm vi của bạn.');
  }

  private async assertCustomersActive(db: store.Db, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const result = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM connect_schema.customer_accounts WHERE id = ANY($1::uuid[]) AND status = 'active'`, [ids]);
    if ((result.rows[0]?.n ?? 0) !== ids.length) throw new BadRequestException('Có khách không tồn tại hoặc đã bị chặn.');
  }

  async updateGroup(p: StaffPrincipal, id: string, body: { title?: unknown; addStaffUserIds?: unknown; addCustomerIds?: unknown; removeMembers?: unknown }): Promise<StaffConversation> {
    await this.require(p, CONNECT_PERMISSIONS.groupManage);
    const conversation = await this.conversationFor(p, id, 'write');
    if (conversation.kind !== 'group') throw new ConflictException('Chỉ sửa được nhóm.');
    this.chat.assertActive({ conversation });
    const addStaff = Array.isArray(body?.addStaffUserIds) ? body.addStaffUserIds.map((x) => requireUuid(x, 'Mã nhân viên')) : [];
    const addCustomers = Array.isArray(body?.addCustomerIds) ? body.addCustomerIds.map((x) => requireUuid(x, 'Mã khách')) : [];
    const remove = Array.isArray(body?.removeMembers)
      ? body.removeMembers.map((m: unknown) => {
          const item = m as { type?: unknown; id?: unknown };
          if (item?.type !== 'staff' && item?.type !== 'customer') throw new BadRequestException('Thành viên cần bớt không hợp lệ.');
          return { type: item.type as 'staff' | 'customer', id: requireUuid(item.id, 'Mã thành viên') };
        })
      : [];
    await this.databases.transaction(p.tenantId, async (db) => {
      if (body?.title !== undefined) {
        const title = cleanDisplayName(body.title, 120);
        if (!title) throw new BadRequestException('Tên nhóm không được trống.');
        await store.setConversationTitle(db, conversation.id, title);
      }
      const valid = await store.activeStaffIds(db, addStaff);
      if (addStaff.some((sid) => !valid.has(sid))) throw new BadRequestException('Có nhân viên không tồn tại hoặc đã ngừng hoạt động.');
      await this.assertCustomersActive(db, addCustomers);
      await this.assertCustomersReachable(p, db, addCustomers);
      for (const sid of addStaff) await store.addParticipant(db, conversation.id, 'staff', sid);
      const newlyAdded: string[] = [];
      for (const cid of addCustomers) if (await store.addParticipant(db, conversation.id, 'customer', cid)) newlyAdded.push(cid);
      // Vết người thêm + "ẩn lịch sử cũ với người mới" nếu nhóm bật (phần W3).
      await afterMembersAdded(db, conversation, [...addStaff.map((sid) => ({ type: 'staff' as const, id: sid })), ...newlyAdded.map((cid) => ({ type: 'customer' as const, id: cid }))], { kind: 'staff', id: p.userId });
      if (newlyAdded.length > 0) await writeNotice(db, p.tenantId, { conversationId: conversation.id, kind: 'added', actorName: p.displayName, groupTitle: conversation.title, text: `${p.displayName} đã thêm bạn vào nhóm "${conversation.title ?? 'trao đổi'}"`, customerRecipientIds: newlyAdded });
      for (const member of remove) await store.removeParticipant(db, conversation.id, member.type, member.id);
      const customers = (await store.activeParticipants(db, conversation.id)).filter((m) => m.participant_type === 'customer').map((m) => m.participant_id);
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'group.update', targetType: 'conversation', targetId: conversation.id, detail: { addStaff, addCustomers, remove } });
      await writeChanged(db, p.tenantId, {
        conversationId: conversation.id, change: 'members', actorType: 'staff', actorId: p.userId,
        customerRecipientIds: [...new Set([...customers, ...remove.filter((m) => m.type === 'customer').map((m) => m.id)])],
      });
    });
    return this.conversation(p, conversation.id);
  }

  /* ----------------------------------- Lời mời ----------------------------------- */

  async invitations(p: StaffPrincipal): Promise<StaffInvitation[]> {
    await this.require(p, CONNECT_PERMISSIONS.inviteManage);
    // Chỉ người xem tất cả mới thấy lời mời của người khác (tên khách trong lời mời cá nhân là thông tin khách).
    return store.listInvitations(await this.databases.pool(p.tenantId), staffCan(p, CONNECT_PERMISSIONS.customerViewAll) ? null : p.userId);
  }

  /** Tạo lời mời. Mã GỐC chỉ trả đúng một lần ở đây; DB chỉ giữ băm. */
  async createInvitation(p: StaffPrincipal, body: CreateInvitationBody, tenantCode: string): Promise<CreateInvitationResponse> {
    await this.require(p, CONNECT_PERMISSIONS.inviteManage);
    const kind = body?.kind === 'group' ? 'group' : 'tenant';
    const hours = Math.min(Math.max(Number(body?.expiresInHours ?? 72) || 72, 1), INVITE_MAX_HOURS);
    const maxUses = body?.maxUses === null || body?.maxUses === undefined ? null : Math.min(Math.max(Math.floor(Number(body.maxUses)), 1), 100_000);
    if (maxUses !== null && !Number.isFinite(maxUses)) throw new BadRequestException('Số lần dùng không hợp lệ.');
    const shared = kind === 'tenant' && body?.shared === true;
    // Lời mời cá nhân (có tên/số biết trước) dùng MỘT LẦN; link chung thì dùng không giới hạn (có giới hạn tốc độ ở cổng khách).
    const inviteeName = shared ? null : cleanDisplayName(body?.inviteeName, 80) || null;
    const inviteePhoneRaw = shared ? null : (body?.inviteePhone ?? null);
    const inviteePhone = inviteePhoneRaw ? normalizePhone(inviteePhoneRaw) : null;
    if (inviteePhoneRaw && !inviteePhone) throw new BadRequestException('Số điện thoại của khách không hợp lệ.');
    const personal = kind === 'tenant' && !shared && Boolean(inviteeName || inviteePhone);
    const personalMax = personal ? 1 : maxUses;
    // Lời mời cá nhân không truyền hạn: theo "Hạn link mời" của công ty (mặc định không hết hạn); link chung / nhóm giữ mặc định 72 giờ.
    const expiresAt = personal && (body?.expiresInHours === undefined || body?.expiresInHours === null)
      ? await this.personalLinkExpiry(await this.databases.pool(p.tenantId))
      : new Date(Date.now() + hours * 3_600_000);
    const code = randomToken(24);
    const row = await this.databases.transaction(p.tenantId, async (db) => {
      let groupId: string | null = null;
      if (kind === 'group') {
        groupId = requireUuid(body?.groupConversationId, 'Mã nhóm');
        const group = await store.conversationById(db, groupId);
        if (!group || group.kind !== 'group') throw new NotFoundException('Không tìm thấy nhóm.');
        this.chat.assertActive({ conversation: group });
        // Link nhóm mời người ngoài vào: chỉ trưởng/phó nhóm hoặc người quản lý nhóm tạo được (thành viên thường thì không).
        const role: string | null = (await store.activeParticipants(db, groupId)).find((m) => m.participant_type === 'staff' && m.participant_id === p.userId)?.role ?? null;
        if (!role || (!staffCan(p, CONNECT_PERMISSIONS.groupManage) && role !== 'owner' && role !== 'deputy')) throw new NotFoundException('Không tìm thấy nhóm.');
        // Người vào bằng link phải được trưởng/phó nhóm DUYỆT (mặc định bật; nhóm đã chủ động chỉnh thì giữ nguyên).
        if (!('joinApproval' in (group.group_settings as object))) await db.query(`UPDATE connect_schema.conversations SET group_settings = group_settings || '{"joinApproval": true}'::jsonb WHERE id = $1`, [groupId]);
      }
      let assignee: string | null = null;
      if (kind === 'tenant') {
        assignee = !shared && body?.assignedUserId ? requireUuid(body.assignedUserId, 'Mã nhân viên') : null;
        if (assignee && !(await store.activeStaffIds(db, [assignee])).has(assignee)) throw new BadRequestException('Nhân viên phụ trách không tồn tại hoặc đã ngừng hoạt động.');
      }
      const inserted = await store.insertInvitation(db, {
        tenantId: p.tenantId, kind, codeHash: sha256(code), codeHint: code.slice(-4), label: cleanDisplayName(body?.label, 120), assignedUserId: assignee, groupConversationId: groupId,
        expiresAt, maxUses: personalMax, createdBy: p.userId, inviteeName, inviteePhone, shared,
      });
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'invitation.create', targetType: 'invitation', targetId: inserted.id, detail: { kind, hours, maxUses } });
      return inserted;
    });
    const path = kind === 'group' ? `/${tenantCode}/nhom/${code}` : shared ? `/${tenantCode}/chung/${code}` : `/${tenantCode}/moi/${code}`;
    return { invitation: store.invitationDto(row), code, path, shortCode: row.short_code };
  }

  async revokeInvitation(p: StaffPrincipal, id: string): Promise<void> {
    await this.require(p, CONNECT_PERMISSIONS.inviteManage);
    const invitationId = requireUuid(id, 'Mã lời mời');
    await this.databases.transaction(p.tenantId, async (db) => {
      if (!(await store.revokeInvitation(db, invitationId, staffCan(p, CONNECT_PERMISSIONS.customerViewAll) ? null : p.userId))) throw new NotFoundException('Không tìm thấy lời mời còn hiệu lực.');
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'invitation.revoke', targetType: 'invitation', targetId: invitationId });
    });
  }

  /**
   * QR CÔNG TY cố định (link chung in danh thiếp/website): lần đầu tự tạo, sau đó luôn trả CÙNG một link cho tới khi quản trị bấm "Đổi mã" (`rotate`).
   * Link không hạn (100 năm), không giới hạn lượt; khách vào bằng link này nằm ở "Chờ nhận". XEM (lần đầu chưa có thì tạo): người mời được khách
   * (`connect.invite.manage`) hoặc quản trị; "Đổi mã" (thu hồi QR đã in): chỉ quản trị công ty.
   */
  async companyLink(p: StaffPrincipal, tenantCode: string, rotate = false): Promise<ConnectCompanyLink> {
    await this.requireAccess(p);
    if (rotate && !this.canConfigure(p)) throw new ForbiddenException('Chỉ quản trị công ty đổi được mã QR công ty.');
    if (!rotate && !this.canConfigure(p) && !staffCan(p, CONNECT_PERMISSIONS.inviteManage)) throw new ForbiddenException('Bạn chưa được cấp quyền mời khách.');
    return this.databases.transaction(p.tenantId, async (db) => {
      await db.query(`SELECT pg_advisory_xact_lock(hashtext('connect-company-link'))`);
      const row = await settingsRow(db);
      if (!row || !('company_link_code' in row)) throw new ConflictException('Máy chủ chưa cập nhật CSDL cho QR công ty (migration 0066). Vui lòng thử lại sau.');
      if (!rotate && row.company_link_code && row.company_link_invitation_id) {
        const current = await db.query<{ created_at: Date }>(
          `SELECT created_at FROM connect_schema.customer_invitations WHERE id = $1 AND revoked_at IS NULL AND expires_at > now() AND shared`,
          [row.company_link_invitation_id],
        );
        if (current.rows[0]) {
          const shortCode = await store.invitationShortCode(db, row.company_link_invitation_id, sha256(row.company_link_code));
          return { path: `/${tenantCode}/chung/${row.company_link_code}`, createdAt: store.iso(current.rows[0].created_at) as string, shortCode };
        }
      }
      if (row.company_link_invitation_id) await db.query(`UPDATE connect_schema.customer_invitations SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, [row.company_link_invitation_id]);
      const code = randomToken(24);
      const inserted = await store.insertInvitation(db, {
        tenantId: p.tenantId, kind: 'tenant', codeHash: sha256(code), codeHint: code.slice(-4), label: 'QR công ty', assignedUserId: null, groupConversationId: null,
        expiresAt: new Date(Date.now() + store.NO_EXPIRY_MS), maxUses: null, createdBy: p.userId, inviteeName: null, inviteePhone: null, shared: true,
      });
      await db.query(`UPDATE connect_schema.settings SET company_link_code = $1, company_link_invitation_id = $2, updated_by = $3, updated_at = now() WHERE id = 1`, [code, inserted.id, p.userId]);
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: rotate ? 'company-link.rotate' : 'company-link.create', targetType: 'invitation', targetId: inserted.id });
      return { path: `/${tenantCode}/chung/${code}`, createdAt: store.iso(inserted.created_at) as string, shortCode: inserted.short_code };
    });
  }

  /* ------------------------------------- Tệp ------------------------------------- */

  async initiateAttachment(p: StaffPrincipal, id: string, input: { fileName?: unknown; contentType?: unknown; sizeBytes?: unknown }): Promise<InitiateAttachmentResponse> {
    const conversation = await this.conversationFor(p, id, 'write');
    this.chat.assertActive({ conversation });
    const fileName = cleanFileName(input?.fileName);
    if (!fileName) throw new BadRequestException('Tên tệp không hợp lệ.');
    const contentType = typeof input?.contentType === 'string' ? input.contentType.toLowerCase().split(';')[0].trim() : '';
    if (!staffFileTypeAllowed(contentType)) throw new BadRequestException('Loại tệp này không gửi được.');
    const sizeBytes = Number(input?.sizeBytes);
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) throw new BadRequestException('Dung lượng tệp không hợp lệ.');
    const maxMb = Number(process.env['CONNECT_MAX_FILE_MB'] ?? DEFAULT_CONNECT_FILE_MB) || DEFAULT_CONNECT_FILE_MB;
    if (sizeBytes > maxMb * 1024 * 1024) throw new BadRequestException(`Mỗi tệp tối đa ${maxMb} MB.`);
    const sizeMb = Math.max(1, Math.ceil(sizeBytes / 1_048_576));
    await this.limits.assertWithin(p.tenantId, CONNECT_LIMIT_FILE_MB, sizeMb).catch(rethrowLimit);
    await this.limits.assertWithin(p.tenantId, CONNECT_LIMIT_STORAGE_MB, sizeMb).catch(rethrowLimit);
    const attachmentId = randomUUID();
    const storageKey = `tenants/${p.tenantId}/connect/${conversation.id}/${attachmentId}/${connectStorageName(fileName, (await store.messageCipher(await this.databases.pool(p.tenantId))).encrypting)}`;
    const stale = await this.databases.transaction(p.tenantId, async (db) => {
      await store.insertAttachment(db, {
        id: attachmentId, conversationId: conversation.id, uploadedByType: 'staff', uploadedBy: p.userId, fileName, contentType, sizeBytes, storageKey, isImage: isImageType(contentType),
      });
      return store.takeStaleAttachments(db, 'staff', p.userId);
    });
    if (stale.length > 0) await this.storage.deleteObjects(stale).catch(() => undefined);
    return {
      attachment: { id: attachmentId, fileName, contentType, sizeBytes, isImage: isImageType(contentType) },
      uploadUrl: await this.storage.createUploadUrl({ key: storageKey, contentType, sizeBytes }),
      uploadHeaders: { 'content-type': contentType },
    };
  }

  async completeAttachment(p: StaffPrincipal, attachmentId: string): Promise<{ readonly id: string }> {
    await this.requireAccess(p);
    const id = requireUuid(attachmentId, 'Mã tệp');
    const db = await this.databases.pool(p.tenantId);
    const attachment = await store.attachmentById(db, id);
    if (!attachment || attachment.uploaded_by_type !== 'staff' || attachment.uploaded_by !== p.userId) throw new NotFoundException('Không tìm thấy tệp.');
    if (attachment.completed) return { id };
    let actual: number;
    try {
      actual = (await this.storage.objectMetadata(attachment.storage_key)).sizeBytes;
    } catch {
      throw new ConflictException('Tệp chưa tải lên xong. Vui lòng thử lại.');
    }
    if (actual !== Number(attachment.size_bytes)) {
      // Tải lên lệch khai báo (có thể là tệp lớn tuỳ ý): xoá object và bản ghi, không để tệp chiếm dung lượng.
      await this.storage.deleteObjects([attachment.storage_key]).catch(() => undefined);
      await store.deleteAttachment(db, id);
      throw new ConflictException('Dung lượng tệp không khớp với khai báo nên đã bị xoá. Vui lòng tải lại.');
    }
    if ((await this.scanner.scan(attachment.storage_key)) === 'infected') {
      await this.storage.deleteObjects([attachment.storage_key]).catch(() => undefined);
      throw new BadRequestException('Tệp bị từ chối vì không an toàn.');
    }
    await store.completeAttachment(db, id);
    return { id };
  }

  /** URL tải có hạn: tệp của khách LUÔN tải về (không mở inline) trừ ảnh, để tệp lạ không chạy trong trang. */
  async attachmentUrl(p: StaffPrincipal, attachmentId: string, download = false): Promise<AttachmentUrl & { readonly scanStatus: string }> {
    await this.requireAccess(p);
    const id = requireUuid(attachmentId, 'Mã tệp');
    const db = await this.databases.pool(p.tenantId);
    const attachment = await store.attachmentById(db, id);
    if (!attachment || !attachment.completed || !attachment.message_id) throw new NotFoundException('Không tìm thấy tệp.');
    await this.conversationFor(p, attachment.conversation_id);
    // Tệp của tin khách đã tự xoá: nhân viên chỉ thấy dòng "Tin đã tự xoá", không tải được tệp (tệp vẫn giữ trong kho cho kiểm toán).
    if (await this.chat.privacy.expired(p.tenantId, db, attachment.message_id)) throw new NotFoundException('Không tìm thấy tệp.');
    // Tin đã bị gỡ (kiểm duyệt) / thu hồi: tệp giữ trong kho cho nhật ký kiểm duyệt nhưng không ai tải được.
    if (await store.messageDeleted(db, attachment.message_id)) throw new NotFoundException('Không tìm thấy tệp.');
    const scan = await db.query<{ scan_status: string }>(`SELECT scan_status FROM connect_schema.attachments WHERE id = $1`, [id]);
    if (scan.rows[0]?.scan_status === 'infected') throw new ForbiddenException('Tệp bị chặn vì không an toàn.');
    const url = await this.storage.createDownloadUrl(attachment.storage_key, DOWNLOAD_TTL_SECONDS, {
      ...(download || !attachment.is_image ? { attachment: true } : { inline: true }), contentType: attachment.content_type, fileName: attachment.file_name,
    });
    return { url, expiresAt: new Date(Date.now() + DOWNLOAD_TTL_SECONDS * 1000).toISOString(), scanStatus: scan.rows[0]?.scan_status ?? 'not_scanned' };
  }

  /** Số tin chưa đọc cho huy hiệu tab Khách hàng. */
  async unreadTotal(p: StaffPrincipal): Promise<{ readonly unread: number }> {
    await this.requireAccess(p);
    const db = await this.databases.pool(p.tenantId);
    const values: unknown[] = [p.userId];
    const visible = this.chat.scope.predicate(await this.scopeCtx(p), 'ca', values);
    const result = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM connect_schema.conversations c LEFT JOIN connect_schema.customer_accounts ca ON ca.id = c.customer_id
        WHERE ((c.kind = 'direct' AND (c.peer_staff_id = $1 OR (c.peer_staff_id IS NULL AND ${visible}))) OR (c.kind = 'group' AND EXISTS (SELECT 1 FROM connect_schema.participants gp WHERE gp.conversation_id = c.id AND gp.participant_type = 'staff' AND gp.participant_id = $1 AND gp.left_at IS NULL)))
          AND EXISTS (SELECT 1 FROM connect_schema.messages m WHERE m.conversation_id = c.id AND m.deleted_at IS NULL AND m.sender_type = 'customer'
                AND m.seq > coalesce((SELECT r.last_read_seq FROM connect_schema.reads r WHERE r.conversation_id = c.id AND r.participant_type = 'staff' AND r.participant_id = $1), 0))`,
      values,
    );
    return { unread: result.rows[0]?.n ?? 0 };
  }

  /* ------------------- Phạm vi: chia sẻ, giao trao đổi, mời đồng nghiệp, cấu hình ------------------- */

  async scopeSettings(p: StaffPrincipal): Promise<ConnectScopeSettings> {
    await this.requireAccess(p);
    return this.chat.scope.settings(await this.databases.pool(p.tenantId));
  }

  /** Cấu hình Connect của công ty (chỉ quản trị): mặc định đã chạy được, đây chỉ là tuỳ chọn nâng cao. */
  async updateScopeSettings(p: StaffPrincipal, body: Partial<ConnectScopeSettings>): Promise<ConnectScopeSettings> {
    await this.requireAccess(p);
    if (!this.canConfigure(p)) throw new ForbiddenException('Chỉ quản trị công ty được đổi cấu hình này.');
    const current = await this.scopeSettings(p);
    const level = body?.defaultShareLevel === undefined ? current.defaultShareLevel : body.defaultShareLevel;
    if (!SHARE_LEVELS.includes(level)) throw new BadRequestException('Mức chia sẻ không hợp lệ.');
    const next: ConnectScopeSettings = {
      defaultShareLevel: level,
      ownersMayChangeShare: typeof body?.ownersMayChangeShare === 'boolean' ? body.ownersMayChangeShare : current.ownersMayChangeShare,
      allowGroupDm: typeof body?.allowGroupDm === 'boolean' ? body.allowGroupDm : current.allowGroupDm,
      notifyOwnerOnDm: typeof body?.notifyOwnerOnDm === 'boolean' ? body.notifyOwnerOnDm : current.notifyOwnerOnDm,
      customerPushPreview: typeof body?.customerPushPreview === 'boolean' ? body.customerPushPreview : current.customerPushPreview,
      zaloNoticeDailyMax: body?.zaloNoticeDailyMax === undefined ? current.zaloNoticeDailyMax : Math.min(Math.max(Math.floor(Number(body.zaloNoticeDailyMax)), 0), 100_000),
      welcomeEnabled: typeof body?.welcomeEnabled === 'boolean' ? body.welcomeEnabled : current.welcomeEnabled,
      welcomeMessage: typeof body?.welcomeMessage === 'string' ? cleanMessageText(body.welcomeMessage, 1000) : current.welcomeMessage,
      customerAutoDeleteAllowed: typeof body?.customerAutoDeleteAllowed === 'boolean' ? body.customerAutoDeleteAllowed : (current.customerAutoDeleteAllowed ?? true),
      customerExportAllowed: typeof body?.customerExportAllowed === 'boolean' ? body.customerExportAllowed : (current.customerExportAllowed ?? true),
      // null (hoặc 0) = không hết hạn; còn lại chỉ 48 | 168 | 720 giờ.
      inviteExpiryHours: body?.inviteExpiryHours === undefined ? (current.inviteExpiryHours ?? null) : body.inviteExpiryHours === null || Number(body.inviteExpiryHours) === 0 ? null : Number(body.inviteExpiryHours),
    };
    if (!Number.isFinite(next.zaloNoticeDailyMax)) throw new BadRequestException('Số tin Zalo mỗi ngày không hợp lệ.');
    if (next.inviteExpiryHours !== null && next.inviteExpiryHours !== undefined && !CONNECT_INVITE_EXPIRY_HOURS_OPTIONS.includes(next.inviteExpiryHours)) throw new BadRequestException('Hạn link mời không hợp lệ.');
    const welcomeChanged = next.welcomeEnabled !== current.welcomeEnabled || next.welcomeMessage !== current.welcomeMessage;
    await this.databases.transaction(p.tenantId, async (db) => {
      await db.query(
        `INSERT INTO connect_schema.settings (id, default_share_level, owners_may_change_share, allow_group_dm, notify_owner_on_dm, customer_push_preview, zalo_notice_daily_max, updated_by, updated_at) VALUES (1, $1, $2, $3, $4, $6, $7, $5, now())
         ON CONFLICT (id) DO UPDATE SET default_share_level = EXCLUDED.default_share_level, owners_may_change_share = EXCLUDED.owners_may_change_share, allow_group_dm = EXCLUDED.allow_group_dm,
           notify_owner_on_dm = EXCLUDED.notify_owner_on_dm, customer_push_preview = EXCLUDED.customer_push_preview, zalo_notice_daily_max = EXCLUDED.zalo_notice_daily_max, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [next.defaultShareLevel, next.ownersMayChangeShare, next.allowGroupDm, next.notifyOwnerOnDm, p.userId, next.customerPushPreview, next.zaloNoticeDailyMax],
      );
      if (welcomeChanged) {
        if (!('welcome_enabled' in ((await settingsRow(db)) ?? {}))) throw new ConflictException('Máy chủ chưa cập nhật CSDL cho tin chào (migration 0066). Vui lòng thử lại sau.');
        await db.query(`UPDATE connect_schema.settings SET welcome_enabled = $1, welcome_message = $2 WHERE id = 1`, [next.welcomeEnabled, next.welcomeMessage]);
      }
      // Cho khách tự xoá tin / xuất PDF (migration core 0073): DB chưa có cột thì báo rõ, không lặng lẽ bỏ qua.
      if (next.customerAutoDeleteAllowed !== current.customerAutoDeleteAllowed || next.customerExportAllowed !== current.customerExportAllowed) {
        if (!('customer_auto_delete_allowed' in ((await settingsRow(db)) ?? {}))) throw new ConflictException('Máy chủ chưa cập nhật CSDL cho tuỳ chọn riêng tư của khách (migration 0073). Vui lòng thử lại sau.');
        await db.query(`UPDATE connect_schema.settings SET customer_auto_delete_allowed = $1, customer_export_allowed = $2 WHERE id = 1`, [next.customerAutoDeleteAllowed, next.customerExportAllowed]);
      }
      // "Hạn link mời" (migration core 0083): chỉ áp cho link cấp SAU khi đổi; link đã gửi giữ hạn cũ.
      if ((next.inviteExpiryHours ?? null) !== (current.inviteExpiryHours ?? null)) {
        if (!('invite_link_hours' in ((await settingsRow(db)) ?? {}))) throw new ConflictException('Máy chủ chưa cập nhật CSDL cho hạn link mời (migration 0083). Vui lòng thử lại sau.');
        await db.query(`UPDATE connect_schema.settings SET invite_link_hours = $1 WHERE id = 1`, [next.inviteExpiryHours ?? 0]);
      }
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'settings.update', targetType: 'settings', detail: { ...next } });
    });
    return next;
  }

  async changeShareLevel(p: StaffPrincipal, customerId: string, level: unknown): Promise<void> {
    await this.requireAccess(p);
    const id = requireUuid(customerId, 'Mã khách');
    if (typeof level !== 'string' || !SHARE_LEVELS.includes(level as ShareLevel)) throw new BadRequestException('Mức chia sẻ không hợp lệ.');
    const settings = await this.chat.scope.settings(await this.databases.pool(p.tenantId));
    await this.databases.transaction(p.tenantId, async (db) => {
      await this.assertCustomerVisible(p, db, id);
      const owner = await this.ownerOf(db, id);
      const privileged = staffCan(p, CONNECT_PERMISSIONS.inboxManage) || staffCan(p, CONNECT_PERMISSIONS.customerViewAll);
      if (!privileged && !(owner === p.userId && settings.ownersMayChangeShare)) throw new ForbiddenException('Bạn chưa được đổi mức chia sẻ của khách này.');
      const before = (await db.query<{ share_level: string }>(`SELECT share_level FROM connect_schema.customer_accounts WHERE id = $1`, [id])).rows[0]?.share_level;
      await db.query(`UPDATE connect_schema.customer_accounts SET share_level = $2, updated_at = now() WHERE id = $1`, [id, level]);
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'customer.share-level', targetType: 'customer', targetId: id, detail: { from: before, to: level } });
    });
  }

  /** Đơn vị còn hoạt động trong sơ đồ tổ chức (kèm tên). */
  private async activeUnits(db: store.Db, ids: readonly string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const result = await db.query<{ id: string; name: string }>(`SELECT id::text, name FROM core_schema.organization_nodes WHERE id = ANY($1::uuid[]) AND category = 'unit' AND deleted_at IS NULL`, [[...ids]]);
    return new Map(result.rows.map((row) => [row.id, row.name]));
  }

  /**
   * "Giao trao đổi": cấp ngay quyền vào khách và hội thoại riêng của khách cho một/nhiều nhân viên hoặc cả đơn vị (không bước chấp nhận), có hạn tuỳ chọn.
   * Người nhận được báo; thu hồi được; mọi lượt ghi nhật ký. Người phụ trách, người quản lý hộp thư và người xem tất cả mới giao được.
   */
  async shareCustomer(p: StaffPrincipal, customerId: string, body: ShareCustomerBody): Promise<CustomerShare[]> {
    await this.requireAccess(p);
    const id = requireUuid(customerId, 'Mã khách');
    const userIds = [...new Set(Array.isArray(body?.userIds) ? body.userIds.map((x) => requireUuid(x, 'Mã nhân viên')) : [])];
    const unitIds = [...new Set(Array.isArray(body?.unitIds) ? body.unitIds.map((x) => requireUuid(x, 'Mã đơn vị')) : [])];
    if (userIds.length + unitIds.length === 0) throw new BadRequestException('Chọn ít nhất một người hoặc một đơn vị.');
    if (userIds.length + unitIds.length > 50) throw new BadRequestException('Mỗi lần giao tối đa 50 người/đơn vị.');
    const note = typeof body?.note === 'string' ? cleanMessageText(body.note, 300) : '';
    const hours = body?.expiresInHours === undefined || body.expiresInHours === null ? null : Math.min(Math.max(Math.floor(Number(body.expiresInHours)), 1), 24 * 365);
    if (hours !== null && !Number.isFinite(hours)) throw new BadRequestException('Hạn không hợp lệ.');
    await this.databases.transaction(p.tenantId, async (db) => {
      await this.assertCustomerVisible(p, db, id);
      const owner = await this.ownerOf(db, id);
      if (!this.canShareCustomer(p, owner)) throw new ForbiddenException('Chỉ người phụ trách hoặc người quản lý hộp thư mới giao trao đổi được.');
      const account = await store.accountById(db, id);
      const conversation = (await store.ensureDirectConversation(db, id, owner)).id;
      const validUsers = await store.activeStaffIds(db, userIds);
      if (userIds.some((uid) => !validUsers.has(uid))) throw new BadRequestException('Có nhân viên không tồn tại hoặc đã ngừng hoạt động.');
      const units = await this.activeUnits(db, unitIds);
      if (unitIds.some((uid) => !units.has(uid))) throw new BadRequestException('Có đơn vị không tồn tại.');
      const expires = hours === null ? null : new Date(Date.now() + hours * 3_600_000);
      const grantees = [...userIds.map((gid) => ({ type: 'user' as const, id: gid })), ...unitIds.map((gid) => ({ type: 'unit' as const, id: gid }))];
      for (const grantee of grantees) {
        await db.query(`UPDATE connect_schema.customer_shares SET revoked_at = now() WHERE customer_id = $1 AND grantee_type = $2 AND grantee_id = $3 AND revoked_at IS NULL`, [id, grantee.type, grantee.id]);
        await db.query(
          `INSERT INTO connect_schema.customer_shares (customer_id, grantee_type, grantee_id, note, expires_at, created_by) VALUES ($1, $2, $3, $4, $5, $6)`,
          [id, grantee.type, grantee.id, note || null, expires, p.userId],
        );
      }
      const members = unitIds.length ? (await membersOfUnits(db, await expandUnitIds(db, unitIds))).userIds : [];
      const recipients = [...new Set([...userIds, ...members])].filter((uid) => uid !== p.userId).slice(0, 300);
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'customer.share', targetType: 'customer', targetId: id, detail: { userIds, unitIds, expiresAt: expires?.toISOString() ?? null } });
      if (recipients.length > 0) {
        await writeAccessGranted(db, p.tenantId, { conversationId: conversation, customerName: account?.display_name ?? 'Khách', kind: 'share', actorUserId: p.userId, actorName: p.displayName, note: note || null, recipientUserIds: recipients, deepLink: `/connect/${conversation}` });
      }
    });
    return this.shares(p, id);
  }

  async shares(p: StaffPrincipal, customerId: string): Promise<CustomerShare[]> {
    await this.requireAccess(p);
    const id = requireUuid(customerId, 'Mã khách');
    const db = await this.databases.pool(p.tenantId);
    await this.assertCustomerVisible(p, db, id);
    const result = await db.query<{ id: string; grantee_type: 'user' | 'unit'; grantee_id: string; note: string | null; expires_at: Date | null; created_by: string | null; created_at: Date }>(
      `SELECT id, grantee_type, grantee_id, note, expires_at, created_by, created_at FROM connect_schema.customer_shares
        WHERE customer_id = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now()) ORDER BY created_at DESC`,
      [id],
    );
    const names = await store.staffNames(db, [...result.rows.filter((r) => r.grantee_type === 'user').map((r) => r.grantee_id), ...result.rows.map((r) => r.created_by ?? '')]);
    const units = await this.activeUnits(db, result.rows.filter((r) => r.grantee_type === 'unit').map((r) => r.grantee_id));
    return result.rows.map((row) => ({
      id: row.id, granteeType: row.grantee_type, granteeId: row.grantee_id, granteeName: (row.grantee_type === 'user' ? names.get(row.grantee_id) : units.get(row.grantee_id)) ?? (row.grantee_type === 'user' ? 'Nhân viên' : 'Đơn vị'),
      note: row.note, expiresAt: store.iso(row.expires_at), createdBy: row.created_by, createdByName: row.created_by ? (names.get(row.created_by) ?? null) : null, createdAt: store.iso(row.created_at) as string,
    }));
  }

  async unshare(p: StaffPrincipal, customerId: string, shareId: string): Promise<void> {
    await this.requireAccess(p);
    const id = requireUuid(customerId, 'Mã khách');
    const sid = requireUuid(shareId, 'Mã lượt giao');
    await this.databases.transaction(p.tenantId, async (db) => {
      await this.assertCustomerVisible(p, db, id);
      if (!this.canShareCustomer(p, await this.ownerOf(db, id))) throw new ForbiddenException('Chỉ người phụ trách hoặc người quản lý hộp thư mới thu hồi được.');
      const done = await db.query(`UPDATE connect_schema.customer_shares SET revoked_at = now() WHERE id = $1 AND customer_id = $2 AND revoked_at IS NULL`, [sid, id]);
      if (!done.rowCount) throw new NotFoundException('Không tìm thấy lượt giao.');
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'customer.unshare', targetType: 'customer', targetId: id, detail: { shareId: sid } });
    });
  }

  /** "Mời đồng nghiệp vào hội thoại": thêm làm THÀNH VIÊN hội thoại riêng với khách (thấy lịch sử, nhắn được). Khách chỉ thấy tên người đã nhắn. */
  async inviteColleagues(p: StaffPrincipal, conversationId: string, body: { userIds?: unknown; note?: unknown }): Promise<StaffConversation> {
    const conversation = await this.conversationFor(p, conversationId, 'write');
    if (conversation.kind !== 'direct' || !conversation.customer_id) throw new ConflictException('Chỉ mời đồng nghiệp vào hội thoại riêng với khách (nhóm dùng "thêm thành viên").');
    const userIds = [...new Set(Array.isArray(body?.userIds) ? body.userIds.map((x) => requireUuid(x, 'Mã nhân viên')) : [])];
    if (userIds.length === 0 || userIds.length > 50) throw new BadRequestException('Chọn từ 1 đến 50 đồng nghiệp.');
    const note = typeof body?.note === 'string' ? cleanMessageText(body.note, 300) : '';
    const customerId = conversation.customer_id;
    await this.databases.transaction(p.tenantId, async (db) => {
      if (!this.canShareCustomer(p, conversation.assigned_user_id) && !(await store.isParticipant(db, conversation.id, 'staff', p.userId))) throw new ForbiddenException('Bạn chưa được mời đồng nghiệp vào hội thoại này.');
      const valid = await store.activeStaffIds(db, userIds);
      if (userIds.some((uid) => !valid.has(uid))) throw new BadRequestException('Có nhân viên không tồn tại hoặc đã ngừng hoạt động.');
      const account = await store.accountById(db, customerId);
      const added: string[] = [];
      for (const uid of userIds) if (await store.addParticipant(db, conversation.id, 'staff', uid)) added.push(uid);
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'conversation.invite', targetType: 'conversation', targetId: conversation.id, detail: { userIds } });
      const recipients = added.filter((uid) => uid !== p.userId);
      if (recipients.length > 0) {
        await writeAccessGranted(db, p.tenantId, { conversationId: conversation.id, customerName: account?.display_name ?? 'Khách', kind: 'invite', actorUserId: p.userId, actorName: p.displayName, note: note || null, recipientUserIds: recipients, deepLink: `/connect/${conversation.id}` });
      }
    });
    return this.conversation(p, conversation.id);
  }

  async removeColleague(p: StaffPrincipal, conversationId: string, userId: string): Promise<void> {
    const conversation = await this.conversationFor(p, conversationId, 'write');
    if (conversation.kind !== 'direct') throw new ConflictException('Chỉ áp dụng cho hội thoại riêng với khách.');
    const uid = requireUuid(userId, 'Mã nhân viên');
    await this.databases.transaction(p.tenantId, async (db) => {
      if (uid !== p.userId && !this.canShareCustomer(p, conversation.assigned_user_id)) throw new ForbiddenException('Chỉ người phụ trách hoặc người quản lý hộp thư mới bớt đồng nghiệp được.');
      await store.removeParticipant(db, conversation.id, 'staff', uid);
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'conversation.uninvite', targetType: 'conversation', targetId: conversation.id, detail: { userId: uid } });
    });
  }

  /** Bảng thông tin truy cập NỘI BỘ của khách: phụ trách, mức chia sẻ, ai được giao, ai là thành viên, nhật ký gần đây (ai đã giao/nhắn riêng). */
  async access(p: StaffPrincipal, customerId: string) {
    await this.requireAccess(p);
    const id = requireUuid(customerId, 'Mã khách');
    const db = await this.databases.pool(p.tenantId);
    await this.assertCustomerVisible(p, db, id);
    const conversation = (await db.query<{ id: string; assigned_user_id: string | null }>(`SELECT id, assigned_user_id FROM connect_schema.conversations WHERE kind = 'direct' AND peer_staff_id IS NULL AND customer_id = $1`, [id])).rows[0];
    const level = (await db.query<{ share_level: ShareLevel }>(`SELECT share_level FROM connect_schema.customer_accounts WHERE id = $1`, [id])).rows[0]?.share_level ?? 'private';
    const colleagues = conversation ? (await store.activeParticipants(db, conversation.id)).filter((m) => m.participant_type === 'staff').map((m) => m.participant_id) : [];
    const audit = await db.query<{ actor_id: string | null; action: string; detail: Record<string, unknown>; created_at: Date }>(
      `SELECT actor_id, action, detail, created_at FROM connect_schema.audit_logs
        WHERE (target_id = $1 OR target_id = $2) AND action IN ('customer.share', 'customer.unshare', 'conversation.dm', 'conversation.invite', 'conversation.uninvite', 'customer.share-level', 'conversation.assign') ORDER BY created_at DESC LIMIT 30`,
      [id, conversation?.id ?? id],
    );
    const names = await store.staffNames(db, [...colleagues, conversation?.assigned_user_id ?? '', ...audit.rows.map((r) => r.actor_id ?? '')]);
    return {
      shareLevel: level,
      /** Khách đã đặt mật khẩu đăng nhập (số + mật khẩu) ở doanh nghiệp này: "Cấp lại link vào" là cách khách đặt lại khi quên. */
      hasPassword: (await store.passwordAccounts(db, [id])).has(id),
      ownerUserId: conversation?.assigned_user_id ?? null,
      ownerName: conversation?.assigned_user_id ? (names.get(conversation.assigned_user_id) ?? null) : null,
      canShare: this.canShareCustomer(p, conversation?.assigned_user_id ?? null),
      colleagues: colleagues.map((uid) => ({ userId: uid, name: names.get(uid) ?? 'Nhân viên' })),
      shares: await this.shares(p, id),
      activity: audit.rows.map((row) => ({ actorName: row.actor_id ? (names.get(row.actor_id) ?? 'Nhân viên') : 'Hệ thống', action: row.action, at: store.iso(row.created_at) as string })),
    };
  }
}

interface ConversationListRow {
  readonly id: string;
  readonly kind: 'direct' | 'group';
  readonly title: string | null;
  readonly customer_id: string | null;
  readonly status: ConversationStatus;
  readonly assigned_user_id: string | null;
  readonly peer_staff_id?: string | null;
  readonly last_message_at: Date | null;
  readonly last_message_preview: string | null;
  readonly created_at: Date;
  readonly customer_name: string | null;
  readonly customer_status: string | null;
  readonly customer_created_at: Date | null;
  readonly customer_last_seen: Date | null;
  readonly phone: string | null;
  readonly phone_verified: boolean | null;
  readonly customer_verification: string | null;
  readonly customer_joined_at: Date | null;
  readonly customer_share_level: ShareLevel | null;
  readonly unread: number;
}

function rethrowLimit(error: unknown): never {
  if (error instanceof HttpException && error.getStatus() === 402) throw new ForbiddenException('Công ty đã hết dung lượng cho tệp trong kênh khách hàng.');
  throw error;
}
