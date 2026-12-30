import { randomUUID } from 'node:crypto';
import {
  CONNECT_PERMISSIONS,
  cleanMessageText,
  type ConnectMessageSentPayload,
  type CustomerAttachment,
} from '@enterprise-platform/contracts-connect';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { Actor, ConnectDatabases } from './connect-deps.js';
import { writeMessageSent } from './connect-events.js';
import * as store from './connect-store.js';

export const MAX_ATTACHMENTS_PER_MESSAGE = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

export function requireUuid(value: unknown, label: string): string {
  if (!isUuid(value)) throw new BadRequestException(`${label} không hợp lệ.`);
  return value.toLowerCase();
}

export interface SendInput {
  readonly body?: unknown;
  readonly attachmentIds?: unknown;
  readonly clientMsgId?: unknown;
  /** Tin được trả lời (đã kiểm cùng hội thoại) và người được nhắc (đã kiểm là thành viên). */
  readonly replyToId?: string | null;
  /** Ảnh/tệp cụ thể của tin được trả lời (đã kiểm thuộc đúng tin đó). DB chưa có cột (migration core 0069) thì không lưu, tin vẫn gửi. */
  readonly replyToAttachmentId?: string | null;
  readonly mentions?: readonly string[];
  readonly kind?: 'text' | 'system';
  /** Nhãn dán (đã kiểm id) hoặc vị trí tĩnh (đã kiểm toạ độ): `body` có thể trống, chữ dự phòng do bên gọi dựng. */
  readonly stickerId?: string | null;
  readonly location?: { lat: number; lng: number; accuracy: number | null; label: string | null } | null;
  readonly systemEvent?: Record<string, unknown> | null;
  /** Hạn tự xoá của tin khách gửi ("Tự xoá tin nhắn sau…"); người gọi chỉ truyền khi DB đã có cột `expires_at` (migration core 0073). */
  readonly expiresAt?: Date | null;
}

export interface SentMessage {
  readonly row: store.MessageRow;
  readonly attachments: CustomerAttachment[];
  readonly duplicate: boolean;
}

/**
 * Ghi một tin vào hội thoại (dùng chung cho khách và nhân viên). Người gọi PHẢI kiểm quyền vào hội thoại trước; ở đây chỉ làm phần ghi: tin,
 * tệp đính kèm (đúng hội thoại, đúng người tải lên), cập nhật hội thoại, đánh dấu đã đọc cho người gửi, và sự kiện outbox cùng giao dịch.
 */
export class ConnectMessaging {
  /** Tenant đã có cột `messages.reply_to_attachment_id` (migration core 0069) chưa; đã có thì nhớ mãi, chưa có thì hỏi lại sau mỗi phút. */
  private readonly replyColumn = new Map<string, { ready: boolean; checkedAt: number }>();

  constructor(private readonly databases: ConnectDatabases) {}

  private async replyColumnReady(tenantId: string, db: store.Db): Promise<boolean> {
    const known = this.replyColumn.get(tenantId);
    if (known && (known.ready || Date.now() - known.checkedAt < 60_000)) return known.ready;
    const ready = await store.hasReplyAttachmentColumn(db);
    this.replyColumn.set(tenantId, { ready, checkedAt: Date.now() });
    return ready;
  }

  async send(tenantId: string, actor: Actor, conversationId: string, input: SendInput): Promise<SentMessage> {
    const body = cleanMessageText(input.body);
    const attachmentIds = Array.isArray(input.attachmentIds) ? input.attachmentIds.map((id) => requireUuid(id, 'Mã tệp')) : [];
    if (attachmentIds.length > MAX_ATTACHMENTS_PER_MESSAGE) throw new BadRequestException(`Mỗi tin tối đa ${MAX_ATTACHMENTS_PER_MESSAGE} tệp.`);
    if (!body && attachmentIds.length === 0 && !input.stickerId && !input.location) throw new BadRequestException('Tin nhắn trống.');
    const clientMsgId = input.clientMsgId === undefined || input.clientMsgId === null ? null : requireUuid(input.clientMsgId, 'Mã tin của máy khách');
    return this.databases.transaction(tenantId, async (db) => {
      const conversation = await store.conversationById(db, conversationId);
      if (!conversation) throw new NotFoundException('Không tìm thấy hội thoại.');
      const replyFile = input.replyToId && input.replyToAttachmentId && (await this.replyColumnReady(tenantId, db)) ? input.replyToAttachmentId : null;
      const { row, duplicate } = await store.insertMessage(db, {
        conversationId, senderType: actor.type, senderId: actor.id, senderName: actor.name, body, clientMsgId,
        replyToId: input.replyToId ?? null, mentions: input.mentions ?? [], stickerId: input.stickerId ?? null, location: input.location ?? null,
        ...(replyFile ? { replyToAttachmentId: replyFile } : {}),
        ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
      });
      if (duplicate) return { row, attachments: (await store.attachmentsOfMessages(db, [row.id])).get(row.id) ?? [], duplicate: true };
      const attached = await store.attachToMessage(db, row.id, conversationId, actor.type, actor.id, attachmentIds);
      if (attached !== new Set(attachmentIds).size) throw new BadRequestException('Có tệp đính kèm không hợp lệ hoặc chưa tải lên xong.');
      const attachments = (await store.attachmentsOfMessages(db, [row.id])).get(row.id) ?? [];
      const preview = body ? body.replace(/\s+/g, ' ').slice(0, 200) : input.stickerId ? 'Nhãn dán' : input.location ? 'Vị trí' : 'Đã gửi tệp đính kèm';
      // Tin tự xoá: cột xem trước của hội thoại (tìm kiếm ở hộp thư nhân viên) không giữ nội dung để hết hạn là hết dấu vết trong danh sách.
      await store.touchConversationLast(db, conversationId, input.expiresAt ? 'Tin nhắn tự xoá' : preview, row.created_at);
      await store.markRead(db, conversationId, actor.type, actor.id);

      const participants = await store.activeParticipants(db, conversationId);
      const customerRecipientIds = participants.filter((p) => p.participant_type === 'customer' && !(actor.type === 'customer' && p.participant_id === actor.id)).map((p) => p.participant_id);
      const staffParticipants = participants.filter((p) => p.participant_type === 'staff' && !(actor.type === 'staff' && p.participant_id === actor.id)).map((p) => p.participant_id);
      const assigned = conversation.assigned_user_id && !(actor.type === 'staff' && actor.id === conversation.assigned_user_id) ? [conversation.assigned_user_id] : [];
      // Người được giao trao đổi đích danh (còn hạn) cũng nhận tin của khách trong hội thoại riêng; người ngoài phạm vi thì không bao giờ nhận.
      const shared = actor.type === 'customer' && conversation.kind === 'direct' && conversation.customer_id && !conversation.peer_staff_id
        ? (await db.query<{ grantee_id: string }>(`SELECT grantee_id FROM connect_schema.customer_shares WHERE customer_id = $1 AND grantee_type = 'user' AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`, [conversation.customer_id])).rows.map((r) => r.grantee_id)
        : [];
      const staffRecipientIds = actor.type === 'customer' || conversation.kind === 'group' ? [...new Set([...assigned, ...staffParticipants, ...shared])] : [];
      const unassignedDirect = actor.type === 'customer' && conversation.kind === 'direct' && !conversation.assigned_user_id && !conversation.peer_staff_id;
      const payload: ConnectMessageSentPayload = {
        conversationId,
        messageId: row.id,
        conversationKind: conversation.kind,
        conversationTitle: conversation.title,
        senderType: actor.type,
        senderId: actor.id,
        senderName: actor.name,
        excerpt: preview,
        hasAttachments: attachments.length > 0,
        customerRecipientIds,
        mentionedIds: [...(input.mentions ?? [])],
        staffRecipientIds,
        recipientPermissions: unassignedDirect ? [CONNECT_PERMISSIONS.inboxShared] : [],
        deepLink: `/connect/${conversationId}`,
        ...(input.expiresAt ? { listPreview: 'Tin nhắn tự xoá' } : {}),
      };
      await writeMessageSent(db, tenantId, payload);
      return { row, attachments, duplicate: false };
    });
  }

  async newId(): Promise<string> {
    return randomUUID();
  }
}
