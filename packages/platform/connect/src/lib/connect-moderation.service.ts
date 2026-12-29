import {
  CONNECT_ACCESS_LOG_EXPORT_LIMIT,
  CONNECT_ACCESS_LOG_PAGE_LIMIT,
  CONNECT_ACCESS_EVENTS,
  CONNECT_MODERATION_REASON_MIN,
  CONNECT_PERMISSIONS,
  accessLogRange,
  maskPhone,
  moderationReason,
  type ConnectAccessEvent,
  type ConnectAccessLogEntry,
  type ConnectAccessLogPage,
  type ConnectModerationAction,
  type ConnectModerationEntry,
  type ConnectModerationPage,
} from '@enterprise-platform/contracts-connect';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { accessDevice, type AccessLogRow } from './connect-access-log.js';
import type { ConnectDatabases } from './connect-deps.js';
import { writeChanged } from './connect-events.js';
import { requireUuid } from './connect-messaging.js';
import type { ConnectPlatformStore } from './connect-platform-store.js';
import type { ConnectStaffService, StaffPrincipal } from './connect-staff.service.js';
import { openJsonKeys, sealJsonKeys } from '@enterprise-platform/platform-chat/message-crypto';
import * as store from './connect-store.js';

/** Hành động trong `connect_schema.audit_logs` là nhật ký kiểm duyệt (không bao giờ bị dọn theo thời hạn giữ nhật ký truy cập). */
export const MODERATION_ACTIONS: readonly ConnectModerationAction[] = ['message.moderate', 'customer.block', 'customer.unblock'];

export function reasonOrThrow(value: unknown): string {
  const reason = moderationReason(value);
  if (!reason) throw new BadRequestException(`Nhập lý do (tối thiểu ${CONNECT_MODERATION_REASON_MIN} ký tự).`);
  return reason;
}

/** Bộ lọc chung của hai nhật ký (chuỗi truy vấn). */
export interface ModerationQuery {
  readonly customerId?: unknown;
  readonly from?: unknown;
  readonly to?: unknown;
  readonly event?: unknown;
  readonly limit?: unknown;
}

function limitOf(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return CONNECT_ACCESS_LOG_PAGE_LIMIT;
  return Math.min(CONNECT_ACCESS_LOG_EXPORT_LIMIT, Math.floor(n));
}

/** Dòng nhật ký truy cập ra DTO (`phone`: che số trừ khi `fullPhone`). */
export function accessEntryDto(row: AccessLogRow, options: { readonly customerName?: string | null; readonly fullPhone?: boolean } = {}): ConnectAccessLogEntry {
  return {
    id: row.id,
    at: store.iso(row.created_at) as string,
    event: row.event,
    scope: row.scope,
    identityId: row.identity_id,
    accountId: row.account_id,
    tenantId: row.tenant_id,
    tenantName: row.tenant_name,
    customerName: options.customerName ?? row.identity_name ?? null,
    phone: row.phone_e164 ? (options.fullPhone ? row.phone_e164 : maskPhone(row.phone_e164)) : null,
    platform: row.platform,
    device: accessDevice(row.device, row.user_agent, row.platform),
    ip: row.ip,
    reason: row.reason,
  };
}

/**
 * KIỂM DUYỆT cho quản trị doanh nghiệp (quyền `connect.moderate`; NĐ 147/2024): gỡ tin của khách (ẩn với mọi người, bản gốc + lý do vào nhật ký kiểm duyệt),
 * xem nhật ký truy cập của khách ở doanh nghiệp mình và nhật ký kiểm duyệt. Khoá / mở khoá tài khoản khách ở `ConnectStaffService.setCustomerStatus`.
 */
export class ConnectModeration {
  constructor(
    private readonly databases: ConnectDatabases,
    private readonly staff: ConnectStaffService,
    private readonly platform: ConnectPlatformStore,
  ) {}

  private async require(p: StaffPrincipal): Promise<void> {
    await this.staff.require(p, CONNECT_PERMISSIONS.moderate);
  }

  /** Gỡ MỘT tin của khách: như thu hồi (nội dung, tệp, ghim biến mất với mọi người) + "Tin nhắn đã bị gỡ". Tệp vẫn giữ trong kho, chỉ nhật ký kiểm duyệt còn biết. */
  async removeMessage(p: StaffPrincipal, messageId: string, reasonRaw: unknown): Promise<void> {
    await this.require(p);
    const reason = reasonOrThrow(reasonRaw);
    const id = requireUuid(messageId, 'Mã tin nhắn');
    const pool = await this.databases.pool(p.tenantId);
    const found = (await pool.query<{ conversation_id: string }>(`SELECT conversation_id FROM connect_schema.messages WHERE id = $1`, [id])).rows[0];
    if (!found) throw new NotFoundException('Không tìm thấy tin nhắn.');
    // Người kiểm duyệt phải thấy được hội thoại này (cùng luật phạm vi với khung chat); không thấy thì như không có.
    await this.staff.visibleConversation(p, found.conversation_id);
    const moderatedColumn = await store.hasColumn(pool, 'messages', 'moderated_at');
    await this.databases.transaction(p.tenantId, async (db) => {
      const row = await store.openMessageRow(db, (await db.query<store.MessageRow>(`SELECT ${store.MESSAGE_COLUMNS} FROM connect_schema.messages WHERE id = $1 FOR UPDATE`, [id])).rows[0]);
      if (!row) throw new NotFoundException('Không tìm thấy tin nhắn.');
      if (row.sender_type !== 'customer') throw new ConflictException('Chỉ gỡ được tin của khách.');
      if (row.deleted_at) throw new ConflictException('Tin đã được gỡ hoặc thu hồi.');
      const files = await store.openAttachmentRows(
        db,
        (
          await db.query<{ file_name: string; content_type: string; size_bytes: string }>(
            `SELECT file_name, content_type, size_bytes::text FROM connect_schema.attachments WHERE message_id = $1 ORDER BY created_at`,
            [id],
          )
        ).rows,
      );
      await db.query(
        `UPDATE connect_schema.messages SET deleted_at = now(), body = '', mentions = '{}', updated_at = now()${moderatedColumn ? ', moderated_at = now()' : ''} WHERE id = $1`,
        [id],
      );
      await db.query(`DELETE FROM connect_schema.pinned_messages WHERE message_id = $1`, [id]);
      // Bản gốc của tin bị gỡ là nội dung tin: mã hoá cả khối `original` khi tenant bật mã hoá (docs/ma-hoa-tin-nhan.md).
      const cipher = await store.messageCipher(db);
      await store.audit(db, {
        actorType: 'staff',
        actorId: p.userId,
        action: 'message.moderate',
        targetType: 'message',
        targetId: id,
        detail: sealJsonKeys(cipher, store.CONNECT_FIELDS.moderationOriginal, {
          reason,
          actorName: p.displayName,
          conversationId: row.conversation_id,
          customerId: row.sender_id,
          original: { body: row.body, sentAt: store.iso(row.created_at), attachments: files.map((f) => ({ name: f.file_name, mimeType: f.content_type, sizeBytes: Number(f.size_bytes) })) },
        }, ['original'], 'object'),
      });
      const customers = (await store.activeParticipants(db, row.conversation_id)).filter((m) => m.participant_type === 'customer').map((m) => m.participant_id);
      await writeChanged(db, p.tenantId, { conversationId: row.conversation_id, change: 'message', actorType: 'staff', actorId: p.userId, customerRecipientIds: customers });
    });
  }

  /** Nhật ký truy cập của khách Ở DOANH NGHIỆP NÀY (phiên vào doanh nghiệp; phiên tài khoản chung dùng cho mọi doanh nghiệp chỉ Super admin xem). */
  async accessLog(p: StaffPrincipal, query: ModerationQuery): Promise<ConnectAccessLogPage> {
    await this.require(p);
    const accountId = typeof query.customerId === 'string' && query.customerId ? requireUuid(query.customerId, 'Mã khách') : null;
    const range = accessLogRange(query.from, query.to);
    const event = CONNECT_ACCESS_EVENTS.includes(query.event as ConnectAccessEvent) ? (query.event as ConnectAccessEvent) : null;
    const { rows, truncated } = await this.platform.accessLog.list({ tenantId: p.tenantId, companyOnly: true, accountId, from: range.from, to: range.to, event, limit: limitOf(query.limit) });
    const ids = [...new Set(rows.map((r) => r.account_id).filter((x): x is string => Boolean(x)))];
    const names = new Map<string, string>();
    if (ids.length > 0) {
      const db = await this.databases.pool(p.tenantId);
      for (const row of (await db.query<{ id: string; display_name: string }>(`SELECT id, display_name FROM connect_schema.customer_accounts WHERE id = ANY($1::uuid[])`, [ids])).rows) names.set(row.id, row.display_name);
    }
    return {
      entries: rows.map((row) => accessEntryDto({ ...row, tenant_name: null }, { customerName: (row.account_id && names.get(row.account_id)) || row.identity_name })),
      truncated,
      retentionMonths: await this.platform.accessLog.retentionMonths(),
    };
  }

  /** Nhật ký kiểm duyệt (gỡ tin, khoá, mở khoá) của doanh nghiệp, mới trước; kèm bản gốc của tin bị gỡ. */
  async moderationLog(p: StaffPrincipal, query: ModerationQuery): Promise<ConnectModerationPage> {
    await this.require(p);
    const customerId = typeof query.customerId === 'string' && query.customerId ? requireUuid(query.customerId, 'Mã khách') : null;
    const range = accessLogRange(query.from, query.to);
    const limit = limitOf(query.limit);
    const params: unknown[] = [MODERATION_ACTIONS];
    const where = [`a.action = ANY($1::varchar[])`];
    if (customerId) {
      params.push(customerId);
      where.push(`(a.target_id = $${params.length}::uuid OR a.detail->>'customerId' = $${params.length}::text)`);
    }
    if (range.from) {
      params.push(range.from);
      where.push(`a.created_at >= $${params.length}`);
    }
    if (range.to) {
      params.push(range.to);
      where.push(`a.created_at < $${params.length}`);
    }
    params.push(limit + 1);
    const db = await this.databases.pool(p.tenantId);
    const rows = (
      await db.query<{ id: string; actor_id: string | null; action: ConnectModerationAction; target_id: string | null; detail: Record<string, unknown> | null; created_at: Date }>(
        `SELECT a.id, a.actor_id, a.action, a.target_id, a.detail, a.created_at FROM connect_schema.audit_logs a WHERE ${where.join(' AND ')}
          ORDER BY a.created_at DESC, a.id DESC LIMIT $${params.length}`,
        params,
      )
    ).rows;
    const shown = rows.slice(0, limit);
    const customerOf = (row: (typeof rows)[number]): string | null =>
      row.action === 'message.moderate' ? (typeof row.detail?.['customerId'] === 'string' ? (row.detail['customerId'] as string) : null) : row.target_id;
    const actors = await store.staffNames(db, shown.map((r) => r.actor_id).filter((x): x is string => Boolean(x)));
    const customerIds = [...new Set(shown.map(customerOf).filter((x): x is string => Boolean(x)))];
    const customers = new Map<string, string>();
    if (customerIds.length > 0) {
      for (const row of (await db.query<{ id: string; display_name: string }>(`SELECT id, display_name FROM connect_schema.customer_accounts WHERE id = ANY($1::uuid[])`, [customerIds])).rows) customers.set(row.id, row.display_name);
    }
    const cipher = await store.messageCipher(db);
    return {
      entries: shown.map((row): ConnectModerationEntry => {
        const detail = openJsonKeys(cipher, store.CONNECT_FIELDS.moderationOriginal, row.detail ?? {}, ['original'], 'object');
        const original = detail['original'] as { body?: unknown; sentAt?: unknown; attachments?: unknown } | undefined;
        const customer = customerOf(row);
        return {
          id: row.id,
          at: store.iso(row.created_at) as string,
          action: row.action,
          actorId: row.actor_id,
          actorName: (row.actor_id && actors.get(row.actor_id)) || (typeof detail['actorName'] === 'string' ? (detail['actorName'] as string) : 'Nhân viên'),
          customerId: customer,
          customerName: customer ? (customers.get(customer) ?? null) : null,
          conversationId: typeof detail['conversationId'] === 'string' ? (detail['conversationId'] as string) : null,
          messageId: row.action === 'message.moderate' ? row.target_id : null,
          reason: typeof detail['reason'] === 'string' ? (detail['reason'] as string) : '',
          original:
            row.action === 'message.moderate' && original
              ? {
                  body: typeof original.body === 'string' ? original.body : '',
                  sentAt: typeof original.sentAt === 'string' ? original.sentAt : null,
                  attachments: Array.isArray(original.attachments)
                    ? (original.attachments as Array<Record<string, unknown>>).map((a) => ({ name: String(a['name'] ?? ''), mimeType: String(a['mimeType'] ?? ''), sizeBytes: Number(a['sizeBytes'] ?? 0) }))
                    : [],
                }
              : null,
        };
      }),
      truncated: rows.length > limit,
    };
  }
}
