import {
  applyPrivacyPatch,
  CONNECT_EXPORT_MAX_MESSAGES,
  type ConnectClearAllResponse,
  type ConnectPrivacyState,
  type ConnectStorageItem,
  type ConnectStorageSummary,
} from '@enterprise-platform/contracts-connect';
import { BadRequestException, ForbiddenException, HttpException, HttpStatus, ServiceUnavailableException } from '@nestjs/common';
import type { ConnectChat } from './connect-chat.service.js';
import type { ConnectCustomerService } from './connect-customer.service.js';
import { customerViewer } from './connect-customer.service.js';
import type { ConnectDatabases, CustomerPrincipal } from './connect-deps.js';
import { buildConversationExport, exportFileName, renderConversationPdf, type ExportMessageRow } from './connect-export.js';
import { notHiddenSql } from './connect-message-actions.store.js';
import { liveMessageSql } from './connect-privacy.js';
import type { RateStore } from './connect-rate-limiter.js';
import * as store from './connect-store.js';

/** Giới hạn tốc độ các thao tác cài đặt của khách (theo tenant + tài khoản; đổi bằng biến môi trường). */
export interface SettingsRateLimits {
  readonly privacy: { readonly limit: number; readonly windowSeconds: number };
  readonly export: { readonly limit: number; readonly windowSeconds: number };
  readonly clearAll: { readonly limit: number; readonly windowSeconds: number };
}

const envInt = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
};

export const settingsRateLimitsFromEnv = (): SettingsRateLimits => ({
  privacy: { limit: envInt('CONNECT_PRIVACY_PER_10MIN', 30), windowSeconds: 600 },
  export: { limit: envInt('CONNECT_EXPORT_PER_HOUR', 10), windowSeconds: 3600 },
  clearAll: { limit: envInt('CONNECT_CLEAR_ALL_PER_HOUR', 5), windowSeconds: 3600 },
});

const STORAGE_DEFAULT = 100;
const STORAGE_MAX = 300;

/**
 * Cài đặt của KHÁCH ở phía doanh nghiệp (thẻ `cx1`; phần W1, mẫu màn 11 + "Dung lượng & lưu trữ"): quyền riêng tư khi chưa có tài khoản, xoá toàn bộ cuộc trò chuyện
 * phía mình, xuất một cuộc ra PDF, liệt kê ảnh/tệp đã gửi/nhận. Mọi thao tác chỉ chạm hội thoại mà khách là thành viên; có giới hạn tốc độ và nhật ký kiểm toán.
 */
export class ConnectCustomerSettingsService {
  constructor(
    private readonly databases: ConnectDatabases,
    private readonly chat: ConnectChat,
    private readonly customers: Pick<ConnectCustomerService, 'conversationIds'>,
    private readonly rates: RateStore | null,
    private readonly limits: SettingsRateLimits = settingsRateLimitsFromEnv(),
  ) {}

  private async limit(kind: keyof SettingsRateLimits, p: CustomerPrincipal): Promise<void> {
    if (!this.rates) return;
    const rule = this.limits[kind];
    const { count, ttlSeconds } = await this.rates.hit(`connect:settings:${kind}:${p.tenantId}:${p.accountId}`, rule.windowSeconds);
    if (count > rule.limit) throw new HttpException({ statusCode: HttpStatus.TOO_MANY_REQUESTS, message: `Bạn thao tác quá nhanh. Vui lòng thử lại sau ${Math.max(ttlSeconds, 1)} giây.` }, HttpStatus.TOO_MANY_REQUESTS);
  }

  /* --------------------------- Quyền riêng tư (khách vãng lai) --------------------------- */

  async privacyState(p: CustomerPrincipal): Promise<ConnectPrivacyState> {
    const db = await this.databases.pool(p.tenantId);
    const columns = await this.chat.privacy.columns(p.tenantId, db);
    const switches = await this.chat.privacy.tenantSwitches(p.tenantId, db);
    return { privacy: await this.chat.privacy.one(p.tenantId, db, p.accountId), autoDeleteAllowed: switches.autoDeleteAllowed && columns.expires, exportAllowed: switches.exportAllowed, ready: columns.privacy };
  }

  /** PUT `me/privacy`: gửi một phần. Có tài khoản thì giao diện dùng `account/privacy` (đồng bộ mọi doanh nghiệp); đây là lối của khách chỉ có phiên doanh nghiệp. */
  async updatePrivacy(p: CustomerPrincipal, body: unknown): Promise<ConnectPrivacyState> {
    await this.limit('privacy', p);
    const db = await this.databases.pool(p.tenantId);
    if (!(await this.chat.privacy.columns(p.tenantId, db)).privacy) throw new ServiceUnavailableException('Tính năng này chưa sẵn sàng cho doanh nghiệp của bạn, vui lòng thử lại sau khi hệ thống được cập nhật.');
    const current = await this.chat.privacy.one(p.tenantId, db, p.accountId);
    const { value, invalid } = applyPrivacyPatch(current, body);
    if (invalid.length > 0) throw new BadRequestException(`Giá trị không hợp lệ: ${invalid.join(', ')}.`);
    const switches = await this.chat.privacy.tenantSwitches(p.tenantId, db);
    if (value.autoDelete !== 'off' && value.autoDelete !== current.autoDelete && !switches.autoDeleteAllowed) throw new ForbiddenException('Doanh nghiệp chưa cho phép tự xoá tin nhắn.');
    await this.databases.transaction(p.tenantId, async (tx) => {
      await tx.query(`UPDATE connect_schema.customer_accounts SET privacy = $2::jsonb, updated_at = now() WHERE id = $1`, [p.accountId, JSON.stringify(value)]);
      const changed = Object.keys(value).filter((key) => value[key as keyof typeof value] !== current[key as keyof typeof current]);
      if (changed.length > 0) await store.audit(tx, { actorType: 'customer', actorId: p.accountId, action: 'customer.privacy', targetType: 'customer', targetId: p.accountId, detail: { changed } });
    });
    return { privacy: value, autoDeleteAllowed: switches.autoDeleteAllowed, exportAllowed: switches.exportAllowed, ready: true };
  }

  /* ----------------------- Xoá toàn bộ cuộc trò chuyện (phía khách) ----------------------- */

  /** Như "Xoá hội thoại" cho từng cuộc: xoá lịch sử phía mình rồi ẩn khỏi danh sách; người khác vẫn còn đủ, tin mới làm cuộc hiện lại. */
  async clearAll(p: CustomerPrincipal): Promise<ConnectClearAllResponse> {
    await this.limit('clearAll', p);
    const viewer = customerViewer(p);
    const ids = await this.customers.conversationIds(p);
    for (const id of ids) await this.chat.clear(p.tenantId, viewer, id, true);
    const db = await this.databases.pool(p.tenantId);
    await store.audit(db, { actorType: 'customer', actorId: p.accountId, action: 'conversation.clear-all', targetType: 'customer', targetId: p.accountId, detail: { count: ids.length } });
    return { count: ids.length };
  }

  /* ------------------------------- Xuất cuộc trò chuyện ------------------------------- */

  async exportPdf(p: CustomerPrincipal, conversationId: string): Promise<{ readonly fileName: string; readonly pdf: Buffer }> {
    const viewer = customerViewer(p);
    const access = await this.chat.access(p.tenantId, viewer, conversationId);
    const db = await this.databases.pool(p.tenantId);
    if (!(await this.chat.privacy.tenantSwitches(p.tenantId, db)).exportAllowed) throw new ForbiddenException('Doanh nghiệp chưa cho phép xuất cuộc trò chuyện.');
    await this.limit('export', p);
    const columns = await this.chat.privacy.columns(p.tenantId, db);
    const cutoff = await this.chat.privacy.cutoffFor(p.tenantId, db, viewer);
    const max = Math.min(envInt('CONNECT_EXPORT_MAX_MESSAGES', CONNECT_EXPORT_MAX_MESSAGES), 20_000);
    const rows = (await db.query<ExportMessageRow>(
      `SELECT m.id, m.sender_type, m.sender_id, m.sender_name, m.body, m.kind, m.created_at, m.deleted_at FROM connect_schema.messages m
        LEFT JOIN connect_schema.conversation_prefs p ON p.conversation_id = m.conversation_id AND p.participant_type = 'customer' AND p.participant_id = $2
        WHERE m.conversation_id = $1 AND m.seq > coalesce(p.cleared_seq, 0) AND ${liveMessageSql('m', columns)} AND ($3::timestamptz IS NULL OR m.created_at >= $3)${notHiddenSql(await this.chat.actionsSchema.ready(p.tenantId, db), 'm', "'customer'", '$2')}
        ORDER BY m.seq DESC LIMIT $4`,
      [access.conversation.id, p.accountId, cutoff, max + 1],
    )).rows;
    // Giải mã trước khi dựng PDF (nội dung xuất ra là bản rõ, như cũ).
    const opened = await store.openMessageRows(db, rows);
    const truncated = rows.length > max;
    const ordered = opened.slice(0, max).reverse();
    const files = new Map<string, string[]>();
    for (const [messageId, list] of await store.attachmentsOfMessages(db, ordered.filter((r) => !r.deleted_at).map((r) => r.id))) files.set(messageId, list.map((file) => file.fileName));
    const [view] = await this.chat.conversationViews(p.tenantId, viewer, [access.conversation.id]);
    const tenantName = await this.chat.tenantDisplayName(p.tenantId);
    const title = view?.alias || (view?.kind === 'direct' && view.isMainChannel ? tenantName : view?.title) || tenantName;
    const model = buildConversationExport({ tenantName, title, customerId: p.accountId, customerName: p.displayName, rows: ordered, files, since: cutoff, truncated });
    const pdf = await renderConversationPdf(model);
    await store.audit(db, { actorType: 'customer', actorId: p.accountId, action: 'conversation.export', targetType: 'conversation', targetId: access.conversation.id, detail: { messages: ordered.length, truncated } });
    return { fileName: exportFileName(title), pdf };
  }

  /* ------------------------------ Dung lượng & lưu trữ ------------------------------ */

  async storage(p: CustomerPrincipal, query: { limit?: unknown }): Promise<ConnectStorageSummary> {
    const viewer = customerViewer(p);
    const db = await this.databases.pool(p.tenantId);
    const columns = await this.chat.privacy.columns(p.tenantId, db);
    const cutoff = await this.chat.privacy.cutoffFor(p.tenantId, db, viewer);
    const limit = Math.min(Math.max(Math.floor(Number(query.limit)) || STORAGE_DEFAULT, 1), STORAGE_MAX);
    // Cùng điều kiện với khung chat của khách: chỉ hội thoại đang là thành viên, bỏ tin thu hồi, đã xoá lịch sử phía mình, ngoài mốc lưu, đã tự xoá.
    const where = `a.completed AND m.deleted_at IS NULL AND m.seq > coalesce(pr.cleared_seq, 0) AND ${liveMessageSql('m', columns)} AND ($2::timestamptz IS NULL OR m.created_at >= $2)`;
    const from = `FROM connect_schema.attachments a JOIN connect_schema.messages m ON m.id = a.message_id
      JOIN connect_schema.participants pa ON pa.conversation_id = a.conversation_id AND pa.participant_type = 'customer' AND pa.participant_id = $1 AND pa.left_at IS NULL
      LEFT JOIN connect_schema.conversation_prefs pr ON pr.conversation_id = a.conversation_id AND pr.participant_type = 'customer' AND pr.participant_id = $1`;
    const totals = (await db.query<{ sent_bytes: string | null; received_bytes: string | null; sent_count: number; received_count: number }>(
      `SELECT sum(a.size_bytes) FILTER (WHERE m.sender_type = 'customer' AND m.sender_id = $1)::text AS sent_bytes,
              sum(a.size_bytes) FILTER (WHERE NOT (m.sender_type = 'customer' AND m.sender_id = $1))::text AS received_bytes,
              count(*) FILTER (WHERE m.sender_type = 'customer' AND m.sender_id = $1)::int AS sent_count,
              count(*) FILTER (WHERE NOT (m.sender_type = 'customer' AND m.sender_id = $1))::int AS received_count
         ${from} WHERE ${where}`,
      [p.accountId, cutoff],
    )).rows[0];
    const rows = (await db.query<{ id: string; conversation_id: string; file_name: string; content_type: string; size_bytes: string; is_image: boolean; mine: boolean; created_at: Date }>(
      `SELECT a.id, a.conversation_id, a.file_name, a.content_type, a.size_bytes::text, a.is_image, (m.sender_type = 'customer' AND m.sender_id = $1) AS mine, m.created_at
         ${from} WHERE ${where} ORDER BY m.created_at DESC, a.id DESC LIMIT $3`,
      [p.accountId, cutoff, limit + 1],
    )).rows;
    const page = await store.openAttachmentRows(db, rows.slice(0, limit));
    const views = await this.chat.conversationViews(p.tenantId, viewer, [...new Set(page.map((row) => row.conversation_id))]);
    const tenantName = await this.chat.tenantDisplayName(p.tenantId);
    const titles = new Map(views.map((view) => [view.id, view.alias || (view.isMainChannel ? tenantName : view.title) || tenantName]));
    const items: ConnectStorageItem[] = page.map((row) => ({
      attachmentId: row.id, conversationId: row.conversation_id, conversationTitle: titles.get(row.conversation_id) ?? tenantName, fileName: row.file_name, contentType: row.content_type,
      sizeBytes: Number(row.size_bytes), isImage: row.is_image, direction: row.mine ? 'sent' : 'received', createdAt: store.iso(row.created_at) as string,
    }));
    return {
      sentBytes: Number(totals?.sent_bytes ?? 0), receivedBytes: Number(totals?.received_bytes ?? 0), sentCount: totals?.sent_count ?? 0, receivedCount: totals?.received_count ?? 0,
      items, truncated: rows.length > limit,
    };
  }
}
