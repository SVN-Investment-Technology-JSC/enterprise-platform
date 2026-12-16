import { randomUUID } from 'node:crypto';
import {
  CONNECT_FEATURE_KEY,
  CONNECT_LIMIT_FILE_MB,
  CONNECT_LIMIT_STORAGE_MB,
  CONNECT_PERMISSIONS,
  cleanDisplayName,
  cleanMessageText,
  type AssignmentHistory,
  type AttachmentUrl,
  type ConnectLabel,
  type ConnectStaffCapabilities,
  type ConversationStatus,
  type CreateInvitationBody,
  type CreateInvitationResponse,
  type InitiateAttachmentBody,
  type InitiateAttachmentResponse,
  type InternalNote,
  type SendMessageBody,
  type StaffConversation,
  type StaffCustomer,
  type StaffInvitation,
  type StaffMessage,
} from '@enterprise-platform/contracts-connect';
import { isTenantAdmin, tenantActionHeld, type TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';
import type { ConnectDatabases, ConnectLimits } from './connect-deps.js';
import { writeAssigned, writeChanged } from './connect-events.js';
import { cleanFileName, DEFAULT_CONNECT_FILE_MB, isImageType, staffFileTypeAllowed, storageSafeName, type ConnectStorage, type FileScanner } from './connect-files.js';
import { ConnectMessaging, requireUuid } from './connect-messaging.js';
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

export type StaffPrincipal = Pick<TenantUserPrincipal, 'tenantId' | 'userId' | 'displayName' | 'roles' | 'permissions'>;

export interface InboxQuery {
  readonly status?: unknown;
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

/**
 * API của NHÂN VIÊN (Customer Inbox). Người gọi là người dùng ERP đã giải quyền từ DB (`authorizedPrincipal`); khách không bao giờ tới được đây vì thẻ khách
 * không phải JWT của Platform. Ghi chú nội bộ chỉ nằm ở các hàm của lớp này.
 */
export class ConnectStaffService {
  constructor(
    private readonly databases: ConnectDatabases,
    private readonly limits: ConnectLimits,
    private readonly messaging: ConnectMessaging,
    private readonly storage: ConnectStorage,
    private readonly scanner: FileScanner,
    private readonly portalOrigin: string | null,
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
      canView: enabled && view,
      canManage: enabled && staffCan(p, CONNECT_PERMISSIONS.inboxManage),
      canInvite: enabled && staffCan(p, CONNECT_PERMISSIONS.inviteManage),
      canManageGroups: enabled && staffCan(p, CONNECT_PERMISSIONS.groupManage),
      portalOrigin: this.portalOrigin,
    };
  }

  /** Mọi route nhân viên: tính năng bật cho tenant VÀ có đúng quyền. */
  async require(p: StaffPrincipal, action: string): Promise<void> {
    try {
      await this.limits.assertFeature(p.tenantId, CONNECT_FEATURE_KEY);
    } catch {
      throw new ForbiddenException('Công ty chưa được bật tính năng Khách hàng (SVN Connect).');
    }
    if (!staffCan(p, action)) throw new ForbiddenException('Bạn chưa được cấp quyền này.');
  }

  private async conversationFor(p: StaffPrincipal, id: string, mode: 'read' | 'write' = 'read'): Promise<store.ConversationRow> {
    await this.require(p, CONNECT_PERMISSIONS.inboxView);
    const conversationId = requireUuid(id, 'Mã hội thoại');
    const db = await this.databases.pool(p.tenantId);
    const conversation = await store.conversationById(db, conversationId);
    if (!conversation) throw new NotFoundException('Không tìm thấy hội thoại.');
    if (conversation.kind === 'group' && !staffCan(p, CONNECT_PERMISSIONS.groupManage) && !(await store.isParticipant(db, conversation.id, 'staff', p.userId))) {
      throw new NotFoundException('Không tìm thấy hội thoại.');
    }
    void mode;
    return conversation;
  }

  /* -------------------------------- Hộp thư -------------------------------- */

  async conversations(p: StaffPrincipal, query: InboxQuery): Promise<StaffConversation[]> {
    await this.require(p, CONNECT_PERMISSIONS.inboxView);
    const db = await this.databases.pool(p.tenantId);
    const where: string[] = [];
    const values: unknown[] = [p.userId];
    /** Thêm một tham số và trả chỗ giữ `$n` của nó. */
    const param = (value: unknown): string => {
      values.push(value);
      return `$${values.length}`;
    };
    // Nhóm: chỉ người quản lý nhóm hoặc thành viên nhóm mới thấy.
    if (!staffCan(p, CONNECT_PERMISSIONS.groupManage)) {
      where.push(`(c.kind = 'direct' OR EXISTS (SELECT 1 FROM connect_schema.participants gp WHERE gp.conversation_id = c.id AND gp.participant_type = 'staff' AND gp.participant_id = $1 AND gp.left_at IS NULL))`);
    }
    if (typeof query.status === 'string' && (STATUSES as readonly string[]).includes(query.status)) where.push(`c.status = ${param(query.status)}`);
    if (query.kind === 'direct' || query.kind === 'group') where.push(`c.kind = ${param(query.kind)}`);
    if (query.assignee === 'me') where.push('c.assigned_user_id = $1');
    else if (query.assignee === 'unassigned') where.push('c.assigned_user_id IS NULL');
    else if (typeof query.assignee === 'string' && UUID_TEXT.test(query.assignee)) where.push(`c.assigned_user_id = ${param(query.assignee)}`);
    if (typeof query.label === 'string' && UUID_TEXT.test(query.label)) {
      where.push(`EXISTS (SELECT 1 FROM connect_schema.conversation_labels cl WHERE cl.conversation_id = c.id AND cl.label_id = ${param(query.label)})`);
    }
    if (typeof query.q === 'string' && query.q.trim()) {
      const like = param(`%${escapeLike(query.q.trim())}%`);
      where.push(`(coalesce(ca.display_name, '') ILIKE ${like} OR coalesce(c.title, '') ILIKE ${like} OR coalesce(ip.subject, '') ILIKE ${like} OR coalesce(c.last_message_preview, '') ILIKE ${like})`);
    }
    const before = typeof query.before === 'string' ? new Date(query.before) : null;
    if (before && !Number.isNaN(before.getTime())) where.push(`coalesce(c.last_message_at, c.created_at) < ${param(before)}`);
    const limit = Math.min(Math.max(Number(query.limit) || 40, 1), 100);
    const unreadOnly = query.unread === true || query.unread === 'true';
    const unreadSql = `(SELECT count(*)::int FROM connect_schema.messages m WHERE m.conversation_id = c.id AND m.deleted_at IS NULL AND m.sender_type = 'customer'
        AND m.seq > coalesce((SELECT r.last_read_seq FROM connect_schema.reads r WHERE r.conversation_id = c.id AND r.participant_type = 'staff' AND r.participant_id = $1), 0))`;
    const sql = `SELECT * FROM (
        SELECT c.id, c.kind, c.title, c.customer_id, c.status, c.assigned_user_id, c.last_message_at, c.last_message_preview, c.created_at,
               ca.display_name AS customer_name, ca.status AS customer_status, ca.created_at AS customer_created_at, ca.last_seen_at AS customer_last_seen,
               ip.subject AS phone, (ip.verified_at IS NOT NULL) AS phone_verified, ie.subject AS email, ${unreadSql} AS unread
          FROM connect_schema.conversations c ${store.CUSTOMER_JOIN}
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ) c ${unreadOnly ? 'WHERE unread > 0' : ''}
      ORDER BY coalesce(last_message_at, created_at) DESC LIMIT ${limit}`;
    const result = await db.query<ConversationListRow>(sql, values);
    return this.toConversations(p, db, result.rows);
  }

  private async toConversations(p: StaffPrincipal, db: store.Db, rows: ConversationListRow[]): Promise<StaffConversation[]> {
    const labels = await store.labelsOf(db, rows.map((row) => row.id));
    const names = await store.staffNames(db, rows.map((row) => row.assigned_user_id).filter((id): id is string => Boolean(id)));
    const out: StaffConversation[] = [];
    for (const row of rows) {
      const members = row.kind === 'group' ? await this.members(db, row.id) : [];
      const customer: StaffCustomer | null = row.customer_id
        ? store.staffCustomerDto({ id: row.customer_id, display_name: row.customer_name ?? 'Khách', status: (row.customer_status as StaffCustomer['status']) ?? 'active', created_at: row.customer_created_at ?? row.created_at, last_seen_at: row.customer_last_seen ?? null, phone: row.phone, email: row.email, phone_verified: row.phone_verified })
        : null;
      out.push({
        id: row.id, kind: row.kind, title: row.kind === 'direct' ? (customer?.displayName ?? 'Khách') : (row.title ?? 'Nhóm'), status: row.status, customer,
        assignedUserId: row.assigned_user_id, assignedName: row.assigned_user_id ? (names.get(row.assigned_user_id) ?? null) : null,
        labels: labels.get(row.id) ?? [], unread: row.unread, lastMessageAt: store.iso(row.last_message_at), lastMessagePreview: row.last_message_preview, members,
      });
    }
    void p;
    return out;
  }

  private async members(db: store.Db, conversationId: string): Promise<StaffConversation['members']> {
    const participants = await store.activeParticipants(db, conversationId);
    const names = await store.staffNames(db, participants.filter((m) => m.participant_type === 'staff').map((m) => m.participant_id));
    return participants.map((m) => ({
      type: m.participant_type, id: m.participant_id, role: m.role,
      displayName: m.participant_type === 'staff' ? (names.get(m.participant_id) ?? 'Nhân viên') : (m.display_name ?? 'Khách'),
    }));
  }

  async conversation(p: StaffPrincipal, id: string): Promise<StaffConversation> {
    const conversation = await this.conversationFor(p, id);
    const db = await this.databases.pool(p.tenantId);
    const result = await db.query<ConversationListRow>(
      `SELECT c.id, c.kind, c.title, c.customer_id, c.status, c.assigned_user_id, c.last_message_at, c.last_message_preview, c.created_at,
              ca.display_name AS customer_name, ca.status AS customer_status, ca.created_at AS customer_created_at, ca.last_seen_at AS customer_last_seen,
              ip.subject AS phone, (ip.verified_at IS NOT NULL) AS phone_verified, ie.subject AS email,
              (SELECT count(*)::int FROM connect_schema.messages m WHERE m.conversation_id = c.id AND m.deleted_at IS NULL AND m.sender_type = 'customer'
                AND m.seq > coalesce((SELECT r.last_read_seq FROM connect_schema.reads r WHERE r.conversation_id = c.id AND r.participant_type = 'staff' AND r.participant_id = $2), 0)) AS unread
         FROM connect_schema.conversations c ${store.CUSTOMER_JOIN} WHERE c.id = $1`,
      [conversation.id, p.userId],
    );
    return (await this.toConversations(p, db, result.rows))[0];
  }

  toMessage(row: store.MessageRow, attachments: StaffMessage['attachments']): StaffMessage {
    const deleted = row.deleted_at !== null;
    return {
      id: row.id, seq: Number(row.seq), conversationId: row.conversation_id, senderType: row.sender_type, senderId: row.sender_id, senderName: row.sender_name,
      body: deleted ? '' : row.body, createdAt: store.iso(row.created_at) as string, deleted, attachments: deleted ? [] : attachments,
    };
  }

  async messages(p: StaffPrincipal, id: string, query: { before?: unknown; limit?: unknown }): Promise<StaffMessage[]> {
    const conversation = await this.conversationFor(p, id);
    const db = await this.databases.pool(p.tenantId);
    const before = Number(query.before);
    const limit = Math.min(Math.max(Number(query.limit) || 40, 1), 100);
    const rows = await store.messagesPage(db, conversation.id, { ...(Number.isFinite(before) && before > 0 ? { beforeSeq: before } : {}), limit });
    const attachments = await store.attachmentsOfMessages(db, rows.map((row) => row.id));
    return rows.map((row) => this.toMessage(row, attachments.get(row.id) ?? []));
  }

  async send(p: StaffPrincipal, id: string, body: SendMessageBody): Promise<StaffMessage> {
    const conversation = await this.conversationFor(p, id, 'write');
    const sent = await this.messaging.send(p.tenantId, { type: 'staff', id: p.userId, name: p.displayName }, conversation.id, body ?? {});
    return this.toMessage(sent.row, sent.attachments);
  }

  async markRead(p: StaffPrincipal, id: string): Promise<{ readonly lastReadSeq: number }> {
    const conversation = await this.conversationFor(p, id);
    const lastReadSeq = await this.databases.transaction(p.tenantId, async (db) => {
      const seq = await store.markRead(db, conversation.id, 'staff', p.userId);
      const participants = await store.activeParticipants(db, conversation.id);
      await writeChanged(db, p.tenantId, {
        conversationId: conversation.id, change: 'read', actorType: 'staff', actorId: p.userId,
        customerRecipientIds: participants.filter((m) => m.participant_type === 'customer').map((m) => m.participant_id),
      });
      return seq;
    });
    return { lastReadSeq };
  }

  /* ---------------------- Phân công, trạng thái, nhãn, ghi chú ---------------------- */

  async assign(p: StaffPrincipal, id: string, assigneeUserId: unknown): Promise<StaffConversation> {
    await this.require(p, CONNECT_PERMISSIONS.inboxManage);
    const conversation = await this.conversationFor(p, id, 'write');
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
        deepLink: `/chat?tab=customers&conversation=${conversation.id}`,
      });
      await writeChanged(db, p.tenantId, { conversationId: conversation.id, change: 'assignment', actorType: 'staff', actorId: p.userId, customerRecipientIds: [] });
    });
    return this.conversation(p, conversation.id);
  }

  async setStatus(p: StaffPrincipal, id: string, status: unknown): Promise<StaffConversation> {
    await this.require(p, CONNECT_PERMISSIONS.inboxManage);
    const conversation = await this.conversationFor(p, id, 'write');
    if (typeof status !== 'string' || !(STATUSES as readonly string[]).includes(status)) throw new BadRequestException('Trạng thái không hợp lệ.');
    await this.databases.transaction(p.tenantId, async (db) => {
      await store.setConversationStatus(db, conversation.id, status as ConversationStatus);
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'conversation.status', targetType: 'conversation', targetId: conversation.id, detail: { from: conversation.status, to: status } });
      await writeChanged(db, p.tenantId, { conversationId: conversation.id, change: 'conversation', actorType: 'staff', actorId: p.userId, customerRecipientIds: [] });
    });
    return this.conversation(p, conversation.id);
  }

  async labels(p: StaffPrincipal): Promise<ConnectLabel[]> {
    await this.require(p, CONNECT_PERMISSIONS.inboxView);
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

  async customers(p: StaffPrincipal, query: { q?: unknown }): Promise<StaffCustomer[]> {
    await this.require(p, CONNECT_PERMISSIONS.inboxView);
    const db = await this.databases.pool(p.tenantId);
    const like = typeof query.q === 'string' && query.q.trim() ? `%${escapeLike(query.q.trim())}%` : null;
    const result = await db.query(
      `SELECT a.id, a.display_name, a.status, a.created_at, a.last_seen_at, ip.subject AS phone, ie.subject AS email, (ip.verified_at IS NOT NULL) AS phone_verified
         FROM connect_schema.customer_accounts a
         LEFT JOIN connect_schema.customer_identities ip ON ip.account_id = a.id AND ip.provider = 'phone'
         LEFT JOIN connect_schema.customer_identities ie ON ie.account_id = a.id AND ie.provider = 'email'
        WHERE a.status <> 'deleted' AND ($1::text IS NULL OR a.display_name ILIKE $1 OR ip.subject ILIKE $1)
        ORDER BY a.display_name LIMIT 100`,
      [like],
    );
    return (result.rows as never[]).map(store.staffCustomerDto);
  }

  async setCustomerStatus(p: StaffPrincipal, customerId: string, status: unknown): Promise<void> {
    await this.require(p, CONNECT_PERMISSIONS.inboxManage);
    const id = requireUuid(customerId, 'Mã khách');
    if (status !== 'active' && status !== 'blocked') throw new BadRequestException('Trạng thái khách không hợp lệ.');
    await this.databases.transaction(p.tenantId, async (db) => {
      const updated = await db.query(`UPDATE connect_schema.customer_accounts SET status = $2, updated_at = now() WHERE id = $1 AND status <> 'deleted'`, [id, status]);
      if (!updated.rowCount) throw new NotFoundException('Không tìm thấy khách.');
      if (status === 'blocked') await store.revokeAccountSessions(db, id);
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: status === 'blocked' ? 'customer.block' : 'customer.unblock', targetType: 'customer', targetId: id });
    });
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
      const groupId = await store.createGroup(db, { title, createdBy: p.userId });
      for (const sid of staffIds) await store.addParticipant(db, groupId, 'staff', sid, sid === p.userId ? 'owner' : 'member');
      for (const cid of customerIds) await store.addParticipant(db, groupId, 'customer', cid);
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'group.create', targetType: 'conversation', targetId: groupId, detail: { staff: staffIds.length, customers: customerIds.length } });
      await writeChanged(db, p.tenantId, { conversationId: groupId, change: 'members', actorType: 'staff', actorId: p.userId, customerRecipientIds: customerIds });
      return groupId;
    });
    return this.conversation(p, id);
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
      for (const sid of addStaff) await store.addParticipant(db, conversation.id, 'staff', sid);
      for (const cid of addCustomers) await store.addParticipant(db, conversation.id, 'customer', cid);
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
    return store.listInvitations(await this.databases.pool(p.tenantId));
  }

  /** Tạo lời mời. Mã GỐC chỉ trả đúng một lần ở đây; DB chỉ giữ băm. */
  async createInvitation(p: StaffPrincipal, body: CreateInvitationBody, tenantCode: string): Promise<CreateInvitationResponse> {
    await this.require(p, CONNECT_PERMISSIONS.inviteManage);
    const kind = body?.kind === 'group' ? 'group' : 'tenant';
    const hours = Math.min(Math.max(Number(body?.expiresInHours ?? 72) || 72, 1), INVITE_MAX_HOURS);
    const maxUses = body?.maxUses === null || body?.maxUses === undefined ? null : Math.min(Math.max(Math.floor(Number(body.maxUses)), 1), 100_000);
    if (maxUses !== null && !Number.isFinite(maxUses)) throw new BadRequestException('Số lần dùng không hợp lệ.');
    const code = randomToken(24);
    const row = await this.databases.transaction(p.tenantId, async (db) => {
      let groupId: string | null = null;
      if (kind === 'group') {
        groupId = requireUuid(body?.groupConversationId, 'Mã nhóm');
        const group = await store.conversationById(db, groupId);
        if (!group || group.kind !== 'group') throw new NotFoundException('Không tìm thấy nhóm.');
        if (!staffCan(p, CONNECT_PERMISSIONS.groupManage) && !(await store.isParticipant(db, groupId, 'staff', p.userId))) throw new NotFoundException('Không tìm thấy nhóm.');
      }
      let assignee: string | null = null;
      if (kind === 'tenant') {
        assignee = body?.assignedUserId ? requireUuid(body.assignedUserId, 'Mã nhân viên') : null;
        if (assignee && !(await store.activeStaffIds(db, [assignee])).has(assignee)) throw new BadRequestException('Nhân viên phụ trách không tồn tại hoặc đã ngừng hoạt động.');
      }
      const inserted = await store.insertInvitation(db, {
        tenantId: p.tenantId, kind, codeHash: sha256(code), codeHint: code.slice(-4), label: cleanDisplayName(body?.label, 120), assignedUserId: assignee, groupConversationId: groupId,
        expiresAt: new Date(Date.now() + hours * 3_600_000), maxUses, createdBy: p.userId,
      });
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'invitation.create', targetType: 'invitation', targetId: inserted.id, detail: { kind, hours, maxUses } });
      return inserted;
    });
    const path = kind === 'group' ? `/${tenantCode}/nhom/${code}` : `/${tenantCode}/moi/${code}`;
    return { invitation: store.invitationDto(row), code, path };
  }

  async revokeInvitation(p: StaffPrincipal, id: string): Promise<void> {
    await this.require(p, CONNECT_PERMISSIONS.inviteManage);
    const invitationId = requireUuid(id, 'Mã lời mời');
    await this.databases.transaction(p.tenantId, async (db) => {
      if (!(await store.revokeInvitation(db, invitationId))) throw new NotFoundException('Không tìm thấy lời mời còn hiệu lực.');
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'invitation.revoke', targetType: 'invitation', targetId: invitationId });
    });
  }

  /* ------------------------------------- Tệp ------------------------------------- */

  async initiateAttachment(p: StaffPrincipal, id: string, input: InitiateAttachmentBody): Promise<InitiateAttachmentResponse> {
    const conversation = await this.conversationFor(p, id, 'write');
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
    const storageKey = `tenants/${p.tenantId}/connect/${conversation.id}/${attachmentId}/${storageSafeName(fileName)}`;
    const stale = await this.databases.transaction(p.tenantId, async (db) => {
      await store.insertAttachment(db, {
        id: attachmentId, conversationId: conversation.id, uploadedByType: 'staff', uploadedBy: p.userId, fileName, contentType, sizeBytes, storageKey, isImage: isImageType(contentType),
      });
      return store.takeStaleAttachments(db, 'staff', p.userId);
    });
    if (stale.length > 0) await this.storage.deleteObjects(stale).catch(() => undefined);
    return {
      attachment: { id: attachmentId, fileName, contentType, sizeBytes, isImage: isImageType(contentType) },
      uploadUrl: await this.storage.createUploadUrl({ key: storageKey, contentType }),
      uploadHeaders: { 'content-type': contentType },
    };
  }

  async completeAttachment(p: StaffPrincipal, attachmentId: string): Promise<{ readonly id: string }> {
    await this.require(p, CONNECT_PERMISSIONS.inboxView);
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
    if (actual !== Number(attachment.size_bytes)) throw new ConflictException('Dung lượng tệp không khớp với khai báo.');
    if ((await this.scanner.scan(attachment.storage_key)) === 'infected') {
      await this.storage.deleteObjects([attachment.storage_key]).catch(() => undefined);
      throw new BadRequestException('Tệp bị từ chối vì không an toàn.');
    }
    await store.completeAttachment(db, id);
    return { id };
  }

  /** URL tải có hạn: tệp của khách LUÔN tải về (không mở inline) trừ ảnh, để tệp lạ không chạy trong trang. */
  async attachmentUrl(p: StaffPrincipal, attachmentId: string, download = false): Promise<AttachmentUrl & { readonly scanStatus: string }> {
    await this.require(p, CONNECT_PERMISSIONS.inboxView);
    const id = requireUuid(attachmentId, 'Mã tệp');
    const db = await this.databases.pool(p.tenantId);
    const attachment = await store.attachmentById(db, id);
    if (!attachment || !attachment.completed || !attachment.message_id) throw new NotFoundException('Không tìm thấy tệp.');
    await this.conversationFor(p, attachment.conversation_id);
    const scan = await db.query<{ scan_status: string }>(`SELECT scan_status FROM connect_schema.attachments WHERE id = $1`, [id]);
    if (scan.rows[0]?.scan_status === 'infected') throw new ForbiddenException('Tệp bị chặn vì không an toàn.');
    const url = await this.storage.createDownloadUrl(attachment.storage_key, DOWNLOAD_TTL_SECONDS, {
      ...(download || !attachment.is_image ? { attachment: true } : { inline: true }), contentType: attachment.content_type, fileName: attachment.file_name,
    });
    return { url, expiresAt: new Date(Date.now() + DOWNLOAD_TTL_SECONDS * 1000).toISOString(), scanStatus: scan.rows[0]?.scan_status ?? 'not_scanned' };
  }

  /** Số tin chưa đọc cho huy hiệu tab Khách hàng. */
  async unreadTotal(p: StaffPrincipal): Promise<{ readonly unread: number }> {
    await this.require(p, CONNECT_PERMISSIONS.inboxView);
    const db = await this.databases.pool(p.tenantId);
    const result = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM connect_schema.conversations c
        WHERE (c.kind = 'direct' OR $2::boolean OR EXISTS (SELECT 1 FROM connect_schema.participants gp WHERE gp.conversation_id = c.id AND gp.participant_type = 'staff' AND gp.participant_id = $1 AND gp.left_at IS NULL))
          AND EXISTS (SELECT 1 FROM connect_schema.messages m WHERE m.conversation_id = c.id AND m.deleted_at IS NULL AND m.sender_type = 'customer'
                AND m.seq > coalesce((SELECT r.last_read_seq FROM connect_schema.reads r WHERE r.conversation_id = c.id AND r.participant_type = 'staff' AND r.participant_id = $1), 0))`,
      [p.userId, staffCan(p, CONNECT_PERMISSIONS.groupManage)],
    );
    return { unread: result.rows[0]?.n ?? 0 };
  }
}

interface ConversationListRow {
  readonly id: string;
  readonly kind: 'direct' | 'group';
  readonly title: string | null;
  readonly customer_id: string | null;
  readonly status: ConversationStatus;
  readonly assigned_user_id: string | null;
  readonly last_message_at: Date | null;
  readonly last_message_preview: string | null;
  readonly created_at: Date;
  readonly customer_name: string | null;
  readonly customer_status: string | null;
  readonly customer_created_at: Date | null;
  readonly customer_last_seen: Date | null;
  readonly phone: string | null;
  readonly phone_verified: boolean | null;
  readonly email: string | null;
  readonly unread: number;
}

function rethrowLimit(error: unknown): never {
  if (error instanceof HttpException && error.getStatus() === 402) throw new ForbiddenException('Công ty đã hết dung lượng cho tệp trong kênh khách hàng.');
  throw error;
}
