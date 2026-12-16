import { randomUUID } from 'node:crypto';
import {
  CONNECT_LIMIT_FILE_MB,
  CONNECT_LIMIT_STORAGE_MB,
  cleanDisplayName,
  type AttachmentUrl,
  type CustomerConversation,
  type CustomerMember,
  type CustomerMessage,
  type CustomerSessionRow,
  type InitiateAttachmentBody,
  type InitiateAttachmentResponse,
  type RegisterDeviceBody,
  type SendMessageBody,
} from '@enterprise-platform/contracts-connect';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';
import type { ConnectDatabases, ConnectLimits, CustomerPrincipal } from './connect-deps.js';
import { writeChanged } from './connect-events.js';
import { cleanFileName, customerFileTypeAllowed, DEFAULT_CONNECT_FILE_MB, isImageType, storageSafeName, type ConnectStorage, type FileScanner } from './connect-files.js';
import { ConnectMessaging, requireUuid } from './connect-messaging.js';
import type { ConnectPlatformStore } from './connect-platform-store.js';
import * as store from './connect-store.js';

const DOWNLOAD_TTL_SECONDS = 120;
const PAGE_SIZE = 40;

/**
 * API của KHÁCH. Mọi hàm nhận `CustomerPrincipal` (đã xác minh) và chỉ chạm hội thoại mà khách là thành viên đang hoạt động; tenant luôn là tenant
 * của thẻ. DTO không có trường nội bộ nào (ghi chú, nhãn, phân công, trạng thái, số điện thoại của người khác).
 */
export class ConnectCustomerService {
  private readonly tenantNames = new Map<string, string>();

  constructor(
    private readonly databases: ConnectDatabases,
    private readonly platform: ConnectPlatformStore,
    private readonly limits: ConnectLimits,
    private readonly messaging: ConnectMessaging,
    private readonly storage: ConnectStorage,
    private readonly scanner: FileScanner,
  ) {}

  private async tenantName(tenantId: string): Promise<string> {
    const cached = this.tenantNames.get(tenantId);
    if (cached) return cached;
    const name = (await this.platform.tenantById(tenantId))?.name ?? 'Doanh nghiệp';
    this.tenantNames.set(tenantId, name);
    return name;
  }

  /** Hội thoại khách là thành viên, nếu không thì 404 (không phân biệt "không có" với "không phải của bạn"). */
  private async member(p: CustomerPrincipal, conversationId: string): Promise<store.ConversationRow> {
    const id = requireUuid(conversationId, 'Mã hội thoại');
    const db = await this.databases.pool(p.tenantId);
    const conversation = (await store.isParticipant(db, id, 'customer', p.accountId)) ? await store.conversationById(db, id) : null;
    if (!conversation) throw new NotFoundException('Không tìm thấy hội thoại.');
    return conversation;
  }

  private async members(p: CustomerPrincipal, conversation: store.ConversationRow): Promise<CustomerMember[]> {
    const db = await this.databases.pool(p.tenantId);
    const participants = await store.activeParticipants(db, conversation.id);
    const names = await store.staffNames(db, participants.filter((m) => m.participant_type === 'staff').map((m) => m.participant_id));
    // Khách chỉ thấy TÊN HIỂN THỊ của nhau (không số điện thoại, không email).
    return participants.map((m) => ({
      type: m.participant_type,
      displayName: m.participant_type === 'staff' ? (names.get(m.participant_id) ?? 'Nhân viên') : (m.display_name ?? 'Khách'),
      isMe: m.participant_type === 'customer' && m.participant_id === p.accountId,
    }));
  }

  async conversations(p: CustomerPrincipal): Promise<CustomerConversation[]> {
    const db = await this.databases.pool(p.tenantId);
    const rows = await store.customerConversations(db, p.accountId);
    const tenantName = await this.tenantName(p.tenantId);
    const out: CustomerConversation[] = [];
    for (const row of rows) {
      out.push({
        id: row.id, kind: row.kind, title: row.kind === 'direct' ? tenantName : (row.title ?? 'Nhóm'),
        lastMessageAt: store.iso(row.last_message_at), lastMessagePreview: row.last_message_preview, unread: row.unread,
        members: row.kind === 'group' ? await this.members(p, row) : [],
      });
    }
    return out;
  }

  async conversation(p: CustomerPrincipal, conversationId: string): Promise<CustomerConversation> {
    const row = await this.member(p, conversationId);
    const db = await this.databases.pool(p.tenantId);
    const listed = (await store.customerConversations(db, p.accountId)).find((c) => c.id === row.id);
    return {
      id: row.id, kind: row.kind, title: row.kind === 'direct' ? await this.tenantName(p.tenantId) : (row.title ?? 'Nhóm'),
      lastMessageAt: store.iso(row.last_message_at), lastMessagePreview: row.last_message_preview, unread: listed?.unread ?? 0, members: await this.members(p, row),
    };
  }

  toMessage(p: CustomerPrincipal, row: store.MessageRow, attachments: CustomerMessage['attachments']): CustomerMessage {
    const deleted = row.deleted_at !== null;
    return {
      id: row.id, seq: Number(row.seq), conversationId: row.conversation_id, senderType: row.sender_type, senderName: row.sender_name,
      isMine: row.sender_type === 'customer' && row.sender_id === p.accountId, body: deleted ? '' : row.body,
      createdAt: store.iso(row.created_at) as string, deleted, attachments: deleted ? [] : attachments,
    };
  }

  async messages(p: CustomerPrincipal, conversationId: string, query: { before?: unknown; limit?: unknown }): Promise<CustomerMessage[]> {
    const conversation = await this.member(p, conversationId);
    const db = await this.databases.pool(p.tenantId);
    const before = Number(query.before);
    const limit = Math.min(Math.max(Number(query.limit) || PAGE_SIZE, 1), 100);
    const rows = await store.messagesPage(db, conversation.id, { ...(Number.isFinite(before) && before > 0 ? { beforeSeq: before } : {}), limit });
    const attachments = await store.attachmentsOfMessages(db, rows.map((row) => row.id));
    return rows.map((row) => this.toMessage(p, row, attachments.get(row.id) ?? []));
  }

  async send(p: CustomerPrincipal, conversationId: string, body: SendMessageBody): Promise<CustomerMessage> {
    const conversation = await this.member(p, conversationId);
    const account = { type: 'customer' as const, id: p.accountId, name: p.displayName };
    const sent = await this.messaging.send(p.tenantId, account, conversation.id, body ?? {});
    return this.toMessage(p, sent.row, sent.attachments);
  }

  async markRead(p: CustomerPrincipal, conversationId: string): Promise<{ readonly lastReadSeq: number }> {
    const conversation = await this.member(p, conversationId);
    const lastReadSeq = await this.databases.transaction(p.tenantId, async (db) => {
      const seq = await store.markRead(db, conversation.id, 'customer', p.accountId);
      await writeChanged(db, p.tenantId, { conversationId: conversation.id, change: 'read', actorType: 'customer', actorId: p.accountId, customerRecipientIds: [] });
      return seq;
    });
    return { lastReadSeq };
  }

  /** Khách được RỜI nhóm (không rời được hội thoại riêng với doanh nghiệp). Không tự tạo nhóm hay thêm người ở MVP. */
  async leave(p: CustomerPrincipal, conversationId: string): Promise<void> {
    const conversation = await this.member(p, conversationId);
    if (conversation.kind !== 'group') throw new ConflictException('Không thể rời hội thoại riêng với doanh nghiệp.');
    await this.databases.transaction(p.tenantId, async (db) => {
      await store.removeParticipant(db, conversation.id, 'customer', p.accountId);
      await store.audit(db, { actorType: 'customer', actorId: p.accountId, action: 'group.leave', targetType: 'conversation', targetId: conversation.id });
      await writeChanged(db, p.tenantId, { conversationId: conversation.id, change: 'members', actorType: 'customer', actorId: p.accountId, customerRecipientIds: [p.accountId] });
    });
  }

  /** Người nhận "đang nhập" (cho realtime-api hỏi qua đường nội bộ): các thành viên khác của hội thoại, nếu `participant` là thành viên. */
  /* ------------------------------------ Tệp ------------------------------------ */

  async initiateAttachment(p: CustomerPrincipal, conversationId: string, input: InitiateAttachmentBody): Promise<InitiateAttachmentResponse> {
    const conversation = await this.member(p, conversationId);
    const fileName = cleanFileName(input?.fileName);
    if (!fileName) throw new BadRequestException('Tên tệp không hợp lệ.');
    const contentType = typeof input?.contentType === 'string' ? input.contentType.toLowerCase().split(';')[0].trim() : '';
    if (!customerFileTypeAllowed(contentType)) throw new BadRequestException('Loại tệp này không gửi được. Chỉ nhận ảnh, PDF, tài liệu văn phòng và văn bản.');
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
        id: attachmentId, conversationId: conversation.id, uploadedByType: 'customer', uploadedBy: p.accountId, fileName, contentType, sizeBytes, storageKey, isImage: isImageType(contentType),
      });
      return store.takeStaleAttachments(db, 'customer', p.accountId);
    });
    if (stale.length > 0) await this.storage.deleteObjects(stale).catch(() => undefined);
    const uploadUrl = await this.storage.createUploadUrl({ key: storageKey, contentType });
    return {
      attachment: { id: attachmentId, fileName, contentType, sizeBytes, isImage: isImageType(contentType) },
      uploadUrl,
      uploadHeaders: { 'content-type': contentType },
    };
  }

  async completeAttachment(p: CustomerPrincipal, attachmentId: string): Promise<{ readonly id: string }> {
    const id = requireUuid(attachmentId, 'Mã tệp');
    const db = await this.databases.pool(p.tenantId);
    const attachment = await store.attachmentById(db, id);
    if (!attachment || attachment.uploaded_by_type !== 'customer' || attachment.uploaded_by !== p.accountId) throw new NotFoundException('Không tìm thấy tệp.');
    if (attachment.completed) return { id };
    let actual: number;
    try {
      actual = (await this.storage.objectMetadata(attachment.storage_key)).sizeBytes;
    } catch {
      throw new ConflictException('Tệp chưa tải lên xong. Vui lòng thử lại.');
    }
    if (actual !== Number(attachment.size_bytes)) throw new ConflictException('Dung lượng tệp không khớp với khai báo.');
    const scan = await this.scanner.scan(attachment.storage_key);
    if (scan === 'infected') {
      await this.storage.deleteObjects([attachment.storage_key]).catch(() => undefined);
      throw new BadRequestException('Tệp bị từ chối vì không an toàn.');
    }
    await store.completeAttachment(db, id);
    return { id };
  }

  /** URL tải có hạn ngắn; chỉ tệp trong hội thoại khách là thành viên. */
  async attachmentUrl(p: CustomerPrincipal, attachmentId: string, download = false): Promise<AttachmentUrl> {
    const id = requireUuid(attachmentId, 'Mã tệp');
    const db = await this.databases.pool(p.tenantId);
    const attachment = await store.attachmentById(db, id);
    if (!attachment || !attachment.completed || !attachment.message_id || !(await store.isParticipant(db, attachment.conversation_id, 'customer', p.accountId))) {
      throw new NotFoundException('Không tìm thấy tệp.');
    }
    const url = await this.storage.createDownloadUrl(attachment.storage_key, DOWNLOAD_TTL_SECONDS, {
      ...(download || !attachment.is_image ? { attachment: true } : { inline: true }),
      contentType: attachment.content_type,
      fileName: attachment.file_name,
    });
    return { url, expiresAt: new Date(Date.now() + DOWNLOAD_TTL_SECONDS * 1000).toISOString() };
  }

  /* ---------------------------- Phiên, thiết bị, hồ sơ ---------------------------- */

  async sessions(p: CustomerPrincipal): Promise<CustomerSessionRow[]> {
    const db = await this.databases.pool(p.tenantId);
    const rows = await store.listSessions(db, p.accountId);
    return rows.map((row) => ({
      id: row.id, platform: row.platform, userAgent: row.user_agent, createdAt: store.iso(row.created_at) as string, lastUsedAt: store.iso(row.last_used_at) as string, current: row.id === p.sessionId,
    }));
  }

  async revokeSession(p: CustomerPrincipal, sessionId: string): Promise<void> {
    const id = requireUuid(sessionId, 'Mã phiên');
    await this.databases.transaction(p.tenantId, async (db) => {
      await store.revokeSession(db, id, p.accountId);
      await store.audit(db, { actorType: 'customer', actorId: p.accountId, action: 'session.revoke', targetType: 'session', targetId: id });
    });
  }

  async updateName(p: CustomerPrincipal, name: unknown): Promise<{ readonly displayName: string }> {
    const displayName = cleanDisplayName(name);
    if (displayName.length < 1) throw new BadRequestException('Tên hiển thị không được trống.');
    const db = await this.databases.pool(p.tenantId);
    await db.query(`UPDATE connect_schema.customer_accounts SET display_name = $2, updated_at = now() WHERE id = $1`, [p.accountId, displayName]);
    return { displayName };
  }

  async registerDevice(p: CustomerPrincipal, body: RegisterDeviceBody): Promise<void> {
    const token = typeof body?.token === 'string' ? body.token.trim() : '';
    if (!token || token.length > 2048) throw new BadRequestException('Mã thiết bị không hợp lệ.');
    if (body.kind !== 'webpush' && body.kind !== 'fcm') throw new BadRequestException('Loại thiết bị không hợp lệ.');
    if (body.kind === 'webpush' && (!/^https:\/\//.test(token) || !body.keys?.p256dh || !body.keys?.auth)) throw new BadRequestException('Đăng ký thông báo trình duyệt không hợp lệ.');
    const platform = ['web', 'android', 'ios'].includes(String(body.platform)) ? String(body.platform) : body.kind === 'webpush' ? 'web' : 'android';
    const db = await this.databases.pool(p.tenantId);
    await store.upsertDevice(db, { accountId: p.accountId, sessionId: p.sessionId, kind: body.kind, platform, token, keys: body.kind === 'webpush' ? { p256dh: body.keys?.p256dh, auth: body.keys?.auth } : null });
  }

  async removeDevice(p: CustomerPrincipal, kind: unknown, token: unknown): Promise<void> {
    if ((kind !== 'webpush' && kind !== 'fcm') || typeof token !== 'string') throw new BadRequestException('Thiết bị không hợp lệ.');
    await store.removeDevice(await this.databases.pool(p.tenantId), p.accountId, kind, token);
  }

  /** Người nhận "đang nhập" của một hội thoại cho một người trong hội thoại đó (đường nội bộ của realtime-api). */
  async typingRecipients(tenantId: string, type: 'staff' | 'customer', participantId: string, conversationId: string): Promise<{ customers: string[]; staffUserIds: string[] } | null> {
    const id = requireUuid(conversationId, 'Mã hội thoại');
    const db = await this.databases.pool(tenantId);
    const conversation = await store.conversationById(db, id);
    if (!conversation) return null;
    const participants = await store.activeParticipants(db, id);
    const isMember = participants.some((m) => m.participant_type === type && m.participant_id === participantId);
    // Nhân viên không nằm trong danh sách thành viên của hội thoại riêng (xem hộp thư chung): người gọi (đường nội bộ) đã kiểm quyền xem.
    if (!isMember && !(type === 'staff' && conversation.kind === 'direct')) return null;
    const customers = participants.filter((m) => m.participant_type === 'customer' && !(type === 'customer' && m.participant_id === participantId)).map((m) => m.participant_id);
    const staff = participants.filter((m) => m.participant_type === 'staff' && !(type === 'staff' && m.participant_id === participantId)).map((m) => m.participant_id);
    if (conversation.assigned_user_id && !(type === 'staff' && conversation.assigned_user_id === participantId)) staff.push(conversation.assigned_user_id);
    return { customers, staffUserIds: [...new Set(staff)] };
  }
}

function rethrowLimit(error: unknown): never {
  if (error instanceof HttpException && error.getStatus() === 402) throw new ForbiddenException('Doanh nghiệp đã hết dung lượng cho tệp trong kênh khách hàng.');
  throw error;
}
