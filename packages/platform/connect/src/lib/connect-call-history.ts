import type { ConnectCallLogPage } from '@enterprise-platform/contracts-connect';
import { NotFoundException } from '@nestjs/common';
import type { ConnectChat } from './connect-chat.service.js';
import { callLogItem, type CallLogRow } from './connect-call-log.js';
import type { ConnectDatabases } from './connect-deps.js';
import { requireUuid } from './connect-messaging.js';
import type { ConnectStaffService, StaffPrincipal } from './connect-staff.service.js';
import * as store from './connect-store.js';
import { schemaReady } from '@enterprise-platform/adapter-database';

const PAGE = 20;
const MAX_PAGE = 50;

const EMPTY: ConnectCallLogPage = { items: [], summary: { total: 0, answered: 0, missed: 0, totalSeconds: 0 }, nextBefore: null };

/**
 * Lịch sử gọi của khách cho NHÂN VIÊN (khối "Hồ sơ ERP" ở cột thông tin khách; mẫu màn 13). Phạm vi như mọi đường đọc: chỉ cuộc gọi của hội thoại mà người xem mở được
 * (`ConnectChat.access`: phạm vi xem khách, nhóm mình là thành viên, hội thoại riêng của chính mình). Khách KHÔNG có đường này.
 */
export class ConnectCallHistory {
  constructor(
    private readonly databases: ConnectDatabases,
    private readonly chat: ConnectChat,
    private readonly staff: Pick<ConnectStaffService, 'chatFor'>,
  ) {}

  /** `GET platform/v1/connect/chat/conversations/:id/calls?before=&limit=` */
  async forConversation(p: StaffPrincipal, conversationId: string, query: { before?: unknown; limit?: unknown }): Promise<ConnectCallLogPage> {
    const { viewer } = await this.staff.chatFor(p);
    const access = await this.chat.access(p.tenantId, viewer, conversationId);
    const db = await this.databases.pool(p.tenantId);
    if (!(await ready(db))) return EMPTY;
    return this.page(db, `l.conversation_id = $1`, [access.conversation.id], query);
  }

  /**
   * `GET platform/v1/connect/customers/:id/calls?before=&limit=`: mọi cuộc gọi có khách này (1-1, nhóm, được thêm vào), CHỈ ở hội thoại người xem mở được. Khách ngoài
   * phạm vi (không mở được hội thoại chính của khách): 404 như mọi đường đọc khách.
   */
  async forCustomer(p: StaffPrincipal, customerId: string, query: { before?: unknown; limit?: unknown }): Promise<ConnectCallLogPage> {
    const id = requireUuid(customerId, 'Mã khách').toLowerCase();
    const { viewer } = await this.staff.chatFor(p);
    const db = await this.databases.pool(p.tenantId);
    const main = (
      await db.query<{ id: string }>(
        `SELECT id FROM connect_schema.conversations WHERE kind = 'direct' AND customer_id = $1 AND peer_staff_id IS NULL ORDER BY created_at LIMIT 1`,
        [id],
      )
    ).rows[0];
    if (!main) throw new NotFoundException('Không tìm thấy khách.');
    await this.chat.access(p.tenantId, viewer, main.id).catch(() => {
      throw new NotFoundException('Không tìm thấy khách.');
    });
    if (!(await ready(db))) return EMPTY;
    // Hội thoại có cuộc gọi của khách này; giữ lại cái người xem mở được (mỗi hội thoại kiểm một lần).
    const conversations = (
      await db.query<{ conversation_id: string }>(`SELECT DISTINCT conversation_id::text AS conversation_id FROM connect_schema.call_logs WHERE $1::uuid = ANY(customer_ids) LIMIT 200`, [id])
    ).rows.map((r: { conversation_id: string }) => r.conversation_id);
    const allowed: string[] = [];
    for (const conversationId of conversations) {
      const ok = await this.chat.access(p.tenantId, viewer, conversationId, db).then(() => true, () => false);
      if (ok) allowed.push(conversationId);
    }
    if (allowed.length === 0) return EMPTY;
    return this.page(db, `$1::uuid = ANY(l.customer_ids) AND l.conversation_id = ANY($2::uuid[])`, [id, allowed], query);
  }

  private async page(db: store.Db, where: string, params: unknown[], query: { before?: unknown; limit?: unknown }): Promise<ConnectCallLogPage> {
    const limit = Math.min(Math.max(Number(query.limit) || PAGE, 1), MAX_PAGE);
    const before = typeof query.before === 'string' && Number.isFinite(Date.parse(query.before)) ? new Date(query.before) : null;
    const beforeParam = params.length + 1;
    const rows = (
      await db.query<CallLogRow>(
        `SELECT l.id, l.call_id, l.conversation_id, c.title AS conversation_title, l.direction, l.media, l.is_group, l.outcome, l.initiator_type, l.initiator_id,
                l.participants, l.staff_ids::text[] AS staff_ids, l.started_at, l.answered_at, l.ended_at, l.duration_seconds
           FROM connect_schema.call_logs l JOIN connect_schema.conversations c ON c.id = l.conversation_id
          WHERE ${where} ${before ? `AND l.ended_at < $${beforeParam}` : ''}
          ORDER BY l.ended_at DESC, l.id DESC LIMIT ${limit + 1}`,
        before ? [...params, before] : params,
      )
    ).rows;
    const summary = (
      await db.query<{ total: string; answered: string; missed: string; seconds: string }>(
        `SELECT count(*)::text AS total, count(*) FILTER (WHERE l.outcome = 'answered')::text AS answered,
                count(*) FILTER (WHERE l.outcome IN ('missed', 'busy'))::text AS missed, coalesce(sum(l.duration_seconds), 0)::text AS seconds
           FROM connect_schema.call_logs l WHERE ${where}`,
        params,
      )
    ).rows[0];
    const items = rows.slice(0, limit).map(callLogItem);
    return {
      items,
      summary: { total: Number(summary?.total ?? 0), answered: Number(summary?.answered ?? 0), missed: Number(summary?.missed ?? 0), totalSeconds: Number(summary?.seconds ?? 0) },
      nextBefore: rows.length > limit ? (items.at(-1)?.endedAt ?? null) : null,
    };
  }
}

async function ready(db: store.Db): Promise<boolean> {
  return schemaReady(db, `SELECT to_regclass('connect_schema.call_logs') IS NOT NULL AS ready`);
}
