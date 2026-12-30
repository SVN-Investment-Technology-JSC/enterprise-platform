import {
  CONNECT_FILE_SEARCH_PAGE,
  CONNECT_FILE_SEARCH_PAGE_MAX,
  CONNECT_FILE_SEARCH_SCAN,
  CONNECT_MESSAGE_PERMISSIONS,
  CONNECT_SEARCH_MIN_LENGTH,
  QUICK_REPLY_BODY_MAX,
  QUICK_REPLY_TITLE_MAX,
  cleanDisplayName,
  cleanMessageText,
  foldQuickReplyText,
  normalizeQuickReplyShortcut,
  type ConnectFileSearchHit,
  type ConnectFileSearchPage,
  type ConnectMarkUnreadResponse,
  type ConnectMessageConversationRef,
  type ConnectMessageSearchPage,
  type ConnectMessageSettings,
  type ConnectQuickReply,
  type ConnectQuickReplyList,
  type ConnectSavedMessagePage,
  type ConnectSaveMessageResponse,
  type CustomerMessageSettingsView,
  type SaveQuickReplyBody,
  type StaffMessageSettingsView,
} from '@enterprise-platform/contracts-connect';
import { isTenantAdmin } from '@enterprise-platform/contracts-identity';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { ConnectDatabases } from './connect-deps.js';
import { writeChanged } from './connect-events.js';
import { liveMessageSql } from './connect-privacy.js';
import type { ConnectChat, Viewer } from './connect-chat.service.js';
import { isUuid, requireUuid } from './connect-messaging.js';
import type { RateStore } from './connect-rate-limiter.js';
import { staffCan, type StaffPrincipal } from './connect-staff.service.js';
import * as store from './connect-store.js';
import { foldSql } from './connect-fold-sql.js';
import { blindSearchCondition, collectSearchMatches, containsFoldedWords } from '@enterprise-platform/platform-chat/message-crypto';
import {
  countQuickReplies,
  isUniqueViolation,
  listQuickReplies,
  mergeMessageSettings,
  messageSettingsColumnsReady,
  notHiddenSql,
  quickReplyById,
  readMessageSettings,
  writeMessageSettings,
  type QuickReplyRow,
} from './connect-message-actions.store.js';

/** Giới hạn tốc độ (theo tenant + người): thao tác tin (lưu, bỏ lưu, xoá với tôi, chưa đọc), tìm trên mọi hội thoại, sửa mẫu trả lời nhanh. Vượt = 429. */
export type MessageActionLimit = 'action' | 'search' | 'template';
export const DEFAULT_MESSAGE_ACTION_LIMITS: Readonly<Record<MessageActionLimit, { limit: number; windowSeconds: number }>> = {
  action: { limit: 120, windowSeconds: 60 },
  search: { limit: 30, windowSeconds: 60 },
  template: { limit: 120, windowSeconds: 3600 },
};

const SAVED_PAGE = 30;
const SAVED_PAGE_MAX = 60;
const SEARCH_PAGE = 20;
const SEARCH_PAGE_MAX = 50;
const SEARCH_MAX_LENGTH = 100;
const NOT_READY = 'Tính năng này chưa sẵn sàng cho doanh nghiệp của bạn, vui lòng thử lại sau khi hệ thống được cập nhật.';

export { VN_ACCENTED, VN_PLAIN } from './connect-fold-sql.js';

/** Câu tìm đã gọn khoảng trắng (chưa bỏ dấu); null khi rỗng hoặc ngắn hơn `CONNECT_SEARCH_MIN_LENGTH`. */
function searchText(q: unknown): string | null {
  if (typeof q !== 'string') return null;
  const text = q.replace(/\s+/g, ' ').trim().slice(0, SEARCH_MAX_LENGTH);
  return text.length < CONNECT_SEARCH_MIN_LENGTH ? null : text;
}

/** Chữ cần tìm: gọn khoảng trắng, bỏ dấu, thoát ký tự đặc biệt của LIKE. Rỗng hoặc ngắn hơn `CONNECT_SEARCH_MIN_LENGTH` = không tìm. */
export function searchPattern(q: unknown): string | null {
  const text = searchText(q);
  if (text === null) return null;
  return `%${foldQuickReplyText(text).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Kiểm và chuẩn hoá đầu vào mẫu trả lời nhanh (tên, nội dung, từ gõ tắt). Lỗi là 400 với câu tiếng Việt. */
export function cleanQuickReplyInput(body: Partial<SaveQuickReplyBody> | null | undefined, partial: boolean): { title?: string; body?: string; shortcut?: string | null } {
  const out: { title?: string; body?: string; shortcut?: string | null } = {};
  if (!partial || body?.title !== undefined) {
    const title = cleanDisplayName(body?.title, QUICK_REPLY_TITLE_MAX);
    if (!title) throw new BadRequestException('Nhập tên mẫu trả lời.');
    out.title = title;
  }
  if (!partial || body?.body !== undefined) {
    if (typeof body?.body === 'string' && body.body.trim().length > QUICK_REPLY_BODY_MAX) throw new BadRequestException(`Nội dung mẫu tối đa ${QUICK_REPLY_BODY_MAX} ký tự.`);
    const text = cleanMessageText(body?.body, QUICK_REPLY_BODY_MAX);
    if (!text) throw new BadRequestException('Nhập nội dung mẫu trả lời.');
    out.body = text;
  }
  if (!partial || body?.shortcut !== undefined) {
    if (body?.shortcut !== undefined && body.shortcut !== null && typeof body.shortcut !== 'string') throw new BadRequestException('Từ gõ tắt không hợp lệ.');
    out.shortcut = normalizeQuickReplyShortcut(body?.shortcut ?? null);
  }
  return out;
}

/** Ngữ cảnh nhân viên do tầng controller dựng từ quyền đã giải (không bao giờ lấy từ client). */
export interface StaffMessageContext {
  readonly tenantId: string;
  readonly viewer: Viewer;
  /** Quản trị công ty: đổi cấu hình tin nhắn. */
  readonly canConfigure: boolean;
  /** `connect.quick_reply.manage` (hoặc quản trị): thêm/sửa/xoá mẫu dùng chung. */
  readonly canManageShared: boolean;
  /** `connect.message.recall_late` (hoặc quản trị). */
  readonly canRecallLate: boolean;
}

/** Ngữ cảnh nhân viên: quyền tính từ vai trò/quyền đã giải ở máy chủ (quản trị công ty có đủ). */
export function staffMessageContext(p: StaffPrincipal, viewer: Viewer): StaffMessageContext {
  return {
    tenantId: p.tenantId,
    viewer,
    canConfigure: isTenantAdmin(p.roles) || p.permissions.includes('tenant.manage'),
    canManageShared: staffCan(p, CONNECT_MESSAGE_PERMISSIONS.quickReplyManage),
    canRecallLate: staffCan(p, CONNECT_MESSAGE_PERMISSIONS.recallLate),
  };
}

interface MessageRowWithSaved extends store.MessageRow {
  readonly saved_at: Date;
}

/**
 * Thao tác tin nhắn của ERP Connect (mẫu màn 12): lưu tin, đánh dấu chưa đọc từ một tin, xoá với tôi, tìm tin trên mọi hội thoại, cấu hình thời hạn thu hồi,
 * mẫu trả lời nhanh của nhân viên. Hai phía dùng chung lõi; quyền vào hội thoại luôn qua `ConnectChat.access` (khách chỉ hội thoại mình là thành viên,
 * nhân viên theo phạm vi xem khách) nên tin của hội thoại khác/tenant khác trả 404 như không tồn tại. Mọi việc chỉ đổi dữ liệu của CHÍNH người gọi.
 */
export class ConnectMessageActions {
  constructor(
    private readonly databases: ConnectDatabases,
    private readonly chat: ConnectChat,
    /** Valkey dùng chung (đúng khi nhiều replica); vắng = không giới hạn (kiểm thử). */
    private readonly rates: RateStore | null = null,
    private readonly limits: Readonly<Record<MessageActionLimit, { limit: number; windowSeconds: number }>> = DEFAULT_MESSAGE_ACTION_LIMITS,
  ) {}

  private async throttle(kind: MessageActionLimit, tenantId: string, viewer: Viewer): Promise<void> {
    if (!this.rates) return;
    const rule = this.limits[kind];
    const { count, ttlSeconds } = await this.rates.hit(`connect:act:msg-${kind}:${tenantId}:${viewer.type}:${viewer.id}`, rule.windowSeconds);
    if (count > rule.limit) throw new HttpException({ statusCode: HttpStatus.TOO_MANY_REQUESTS, message: `Bạn thao tác quá nhanh. Vui lòng thử lại sau ${Math.max(ttlSeconds, 1)} giây.` }, HttpStatus.TOO_MANY_REQUESTS);
  }

  private async requireReady(tenantId: string, db: store.Db): Promise<void> {
    if (!(await this.chat.actionsSchema.ready(tenantId, db))) throw new ServiceUnavailableException(NOT_READY);
  }

  /** Báo các thiết bị KHÁC của chính người này tải lại (tín hiệu chỉ mang id hội thoại). */
  private async signalSelf(db: store.Db, tenantId: string, viewer: Viewer, conversationId: string): Promise<void> {
    await writeChanged(db, tenantId, { conversationId, change: 'conversation', actorType: viewer.type, actorId: viewer.id, customerRecipientIds: viewer.type === 'customer' ? [viewer.id] : [] }).catch(() => undefined);
  }

  /**
   * Tin người gọi đang THẤY: có thật, thuộc hội thoại người gọi vào được (404 nếu không), sau mốc "xoá lịch sử" của mình và chưa bị mình "Xoá với tôi".
   * Không lộ tin có tồn tại hay không: mọi trường hợp đều 404 cùng câu.
   */
  private async visibleMessage(tenantId: string, viewer: Viewer, messageId: unknown, db: store.Db): Promise<store.MessageRow & { cleared: number }> {
    const id = requireUuid(messageId, 'Mã tin');
    const row = await store.openMessageRow(db, (await db.query<store.MessageRow>(`SELECT ${store.MESSAGE_COLUMNS} FROM connect_schema.messages WHERE id = $1`, [id])).rows[0]);
    if (!row) throw new NotFoundException('Không tìm thấy tin nhắn.');
    await this.chat.access(tenantId, viewer, row.conversation_id, db);
    const cleared = Number((await db.query<{ cleared_seq: string }>(`SELECT cleared_seq::text FROM connect_schema.conversation_prefs WHERE conversation_id = $1 AND participant_type = $2 AND participant_id = $3`, [row.conversation_id, viewer.type, viewer.id])).rows[0]?.cleared_seq ?? 0);
    if (Number(row.seq) <= cleared) throw new NotFoundException('Không tìm thấy tin nhắn.');
    if (await this.chat.actionsSchema.ready(tenantId, db)) {
      const hidden = await db.query(`SELECT 1 FROM connect_schema.message_hides WHERE message_id = $1 AND participant_type = $2 AND participant_id = $3`, [id, viewer.type, viewer.id]);
      if ((hidden.rowCount ?? 0) > 0) throw new NotFoundException('Không tìm thấy tin nhắn.');
    }
    // Quyền riêng tư của khách (W1): khách không còn thấy tin quá hạn tự xoá và tin cũ hơn mốc "Lưu lịch sử chat" của mình.
    if (viewer.type === 'customer') {
      const cutoff = await this.chat.privacy.cutoffFor(tenantId, db, viewer);
      if ((cutoff && row.created_at.getTime() < cutoff.getTime()) || (await this.chat.privacy.expired(tenantId, db, id))) throw new NotFoundException('Không tìm thấy tin nhắn.');
    }
    return { ...row, cleared };
  }

  /** Tên hội thoại như CHÍNH người xem thấy (tên gợi nhớ nếu có), theo lô. */
  private async conversationRefs(tenantId: string, viewer: Viewer, ids: readonly string[]): Promise<Map<string, ConnectMessageConversationRef>> {
    const unique = [...new Set(ids)];
    const views = await this.chat.conversationViews(tenantId, viewer, unique);
    const tenantName = await this.chat.tenantDisplayName(tenantId).catch(() => '');
    return new Map(views.map((view) => [view.id, { id: view.id, kind: view.kind === 'group' ? 'group' : 'direct', title: view.alias || view.title || (view.kind === 'group' ? 'Nhóm' : tenantName || 'Cuộc trò chuyện') }]));
  }

  /** Lọc những hội thoại người gọi còn vào được (khách: còn là thành viên; nhân viên: theo phạm vi). */
  private async accessible(tenantId: string, viewer: Viewer, ids: readonly string[], db: store.Db): Promise<Set<string>> {
    const ok = new Set<string>();
    for (const id of new Set(ids)) {
      try {
        await this.chat.access(tenantId, viewer, id, db);
        ok.add(id);
      } catch (error) {
        if (!(error instanceof NotFoundException)) throw error;
      }
    }
    return ok;
  }

  /* --------------------------------------- Lưu tin --------------------------------------- */

  /** "⭐ Lưu tin nhắn" / bỏ lưu: chỉ tin chữ hoặc thẻ nghiệp vụ chưa thu hồi; tối đa `savedMessagesMax` tin mỗi người (cấu hình công ty). */
  async save(tenantId: string, viewer: Viewer, messageId: string, on: boolean): Promise<ConnectSaveMessageResponse> {
    if (viewer.type === 'customer') await this.throttle('action', tenantId, viewer);
    return this.databases.transaction(tenantId, async (db) => {
      await this.requireReady(tenantId, db);
      const row = await this.visibleMessage(tenantId, viewer, messageId, db);
      if (!on) {
        await db.query(`DELETE FROM connect_schema.saved_messages WHERE participant_type = $1 AND participant_id = $2 AND message_id = $3`, [viewer.type, viewer.id, row.id]);
        await this.signalSelf(db, tenantId, viewer, row.conversation_id);
        return { messageId: row.id, saved: false, savedAt: null };
      }
      if (row.deleted_at) throw new ConflictException('Tin đã được thu hồi.');
      if ((row.kind as string) !== 'text' && (row.kind as string) !== 'erp_card') throw new ConflictException('Không lưu được tin này.');
      if (await this.chat.privacy.expired(tenantId, db, row.id)) throw new ConflictException('Tin đã tự xoá.');
      const existing = (await db.query<{ saved_at: Date }>(`SELECT saved_at FROM connect_schema.saved_messages WHERE participant_type = $1 AND participant_id = $2 AND message_id = $3`, [viewer.type, viewer.id, row.id])).rows[0];
      if (existing) return { messageId: row.id, saved: true, savedAt: store.iso(existing.saved_at) };
      const { savedMessagesMax } = await readMessageSettings(db);
      // Tin đã lưu nhưng đã bị thu hồi không còn hiện nên không tính vào hạn mức.
      const count = (await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM connect_schema.saved_messages s JOIN connect_schema.messages m ON m.id = s.message_id WHERE s.participant_type = $1 AND s.participant_id = $2 AND m.deleted_at IS NULL`,
        [viewer.type, viewer.id],
      )).rows[0]?.n ?? 0;
      if (count >= savedMessagesMax) throw new ConflictException(`Bạn đã lưu tối đa ${savedMessagesMax} tin. Bỏ lưu bớt tin cũ rồi thử lại.`);
      const inserted = await db.query<{ saved_at: Date }>(
        `INSERT INTO connect_schema.saved_messages (participant_type, participant_id, message_id, conversation_id) VALUES ($1, $2, $3, $4)
         ON CONFLICT (participant_type, participant_id, message_id) DO UPDATE SET saved_at = connect_schema.saved_messages.saved_at RETURNING saved_at`,
        [viewer.type, viewer.id, row.id, row.conversation_id],
      );
      await this.signalSelf(db, tenantId, viewer, row.conversation_id);
      return { messageId: row.id, saved: true, savedAt: store.iso(inserted.rows[0]?.saved_at) };
    });
  }

  /**
   * Màn "Tin nhắn đã lưu": mới lưu trước, cả mọi hội thoại người gọi còn vào được (hoặc một hội thoại khi có `conversationId`). Bỏ tin đã thu hồi, tin đã
   * "Xoá với tôi" và tin trước mốc xoá lịch sử của mình (những tin đó không còn mở được trong hội thoại).
   */
  async savedPage(tenantId: string, viewer: Viewer, query: { conversationId?: unknown; before?: unknown; limit?: unknown }): Promise<ConnectSavedMessagePage> {
    const db = await this.databases.pool(tenantId);
    if (!(await this.chat.actionsSchema.ready(tenantId, db))) return { items: [], hasMore: false, nextBefore: null };
    let conversationId: string | null = null;
    if (query.conversationId !== undefined && query.conversationId !== '') {
      conversationId = (await this.chat.access(tenantId, viewer, query.conversationId)).conversation.id;
    }
    const limit = Math.min(Math.max(Number(query.limit) || SAVED_PAGE, 1), SAVED_PAGE_MAX);
    const before = typeof query.before === 'string' && isUuid(query.before) ? query.before.toLowerCase() : null;
    // Khách (W1): bỏ tin quá hạn tự xoá và tin cũ hơn mốc "Lưu lịch sử chat"; nhân viên vẫn thấy dòng "Tin đã tự xoá".
    const columns = await this.chat.privacy.columns(tenantId, db);
    const cutoff = await this.chat.privacy.cutoffFor(tenantId, db, viewer);
    const rows = (await db.query<MessageRowWithSaved>(
      `SELECT ${store.MESSAGE_COLUMNS_PREFIXED('m')}, s.saved_at
         FROM connect_schema.saved_messages s JOIN connect_schema.messages m ON m.id = s.message_id
         LEFT JOIN connect_schema.conversation_prefs p ON p.conversation_id = m.conversation_id AND p.participant_type = s.participant_type AND p.participant_id = s.participant_id
        WHERE s.participant_type = $1 AND s.participant_id = $2 AND m.deleted_at IS NULL AND m.seq > coalesce(p.cleared_seq, 0)
          AND ($3::uuid IS NULL OR m.conversation_id = $3::uuid)
          AND ($4::uuid IS NULL OR (s.saved_at, s.message_id) < (SELECT s2.saved_at, s2.message_id FROM connect_schema.saved_messages s2 WHERE s2.participant_type = $1 AND s2.participant_id = $2 AND s2.message_id = $4::uuid))
          ${notHiddenSql(true, 'm', '$1', '$2')}
          AND ${viewer.type === 'customer' ? liveMessageSql('m', columns) : 'true'} AND ($6::timestamptz IS NULL OR m.created_at >= $6)
          ${viewer.type === 'customer' ? `AND EXISTS (SELECT 1 FROM connect_schema.participants cp WHERE cp.conversation_id = m.conversation_id AND cp.participant_type = 'customer' AND cp.participant_id = $2 AND cp.left_at IS NULL)` : ''}
        ORDER BY s.saved_at DESC, s.message_id DESC LIMIT $5`,
      [viewer.type, viewer.id, conversationId, before, limit + 1, cutoff],
    )).rows;
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    // Nhân viên: hội thoại có thể đã ra khỏi phạm vi (chuyển phụ trách, hết hạn giao): kiểm lại từng hội thoại.
    const allowed = viewer.type === 'customer' ? new Set(page.map((row) => row.conversation_id)) : await this.accessible(tenantId, viewer, page.map((row) => row.conversation_id), db);
    const kept = page.filter((row) => allowed.has(row.conversation_id));
    const views = await this.chat.messageViews(tenantId, viewer, kept);
    const refs = await this.conversationRefs(tenantId, viewer, kept.map((row) => row.conversation_id));
    return {
      items: kept.map((row, index) => ({
        message: views[index],
        conversation: refs.get(row.conversation_id) ?? { id: row.conversation_id, kind: 'direct', title: 'Cuộc trò chuyện' },
        savedAt: store.iso(row.saved_at) as string,
      })),
      hasMore,
      nextBefore: hasMore ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /* ----------------------------------- Xoá với tôi ----------------------------------- */

  /** "🗑 Xoá với tôi": ẩn MỘT tin với chính người gọi (người khác vẫn thấy đủ); tin đã lưu thì bỏ lưu luôn. Dòng thông báo hệ thống không xoá được. */
  async hide(tenantId: string, viewer: Viewer, messageId: string): Promise<void> {
    if (viewer.type === 'customer') await this.throttle('action', tenantId, viewer);
    await this.databases.transaction(tenantId, async (db) => {
      await this.requireReady(tenantId, db);
      const row = await this.visibleMessage(tenantId, viewer, messageId, db);
      if (row.kind === 'system') throw new ConflictException('Không xoá được dòng thông báo này.');
      await db.query(
        `INSERT INTO connect_schema.message_hides (participant_type, participant_id, message_id, conversation_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [viewer.type, viewer.id, row.id, row.conversation_id],
      );
      await db.query(`DELETE FROM connect_schema.saved_messages WHERE participant_type = $1 AND participant_id = $2 AND message_id = $3`, [viewer.type, viewer.id, row.id]);
      await this.signalSelf(db, tenantId, viewer, row.conversation_id);
    });
  }

  /* ------------------------------ Đánh dấu chưa đọc từ một tin ------------------------------ */

  /**
   * "✔ Đánh dấu chưa đọc" từ một tin: vị trí đã đọc của CHÍNH người gọi lùi về ngay trước tin đó và hội thoại có dấu chưa đọc. Không đổi "đã xem" mà người khác
   * thấy (giữ thời điểm đọc cũ). Mở lại hội thoại (đánh dấu đã đọc) là hết.
   */
  async markUnreadFrom(tenantId: string, viewer: Viewer, messageId: string): Promise<ConnectMarkUnreadResponse> {
    if (viewer.type === 'customer') await this.throttle('action', tenantId, viewer);
    const conversationId = await this.databases.transaction(tenantId, async (db) => {
      const row = await this.visibleMessage(tenantId, viewer, messageId, db);
      if (row.kind === 'system') throw new ConflictException('Không đánh dấu chưa đọc từ dòng thông báo này.');
      const seq = Math.max(Number(row.seq) - 1, row.cleared);
      // Hàng mới (chưa từng đọc): thời điểm đọc là mốc 0 để người khác không thấy "Đã xem".
      await db.query(
        `INSERT INTO connect_schema.reads (conversation_id, participant_type, participant_id, last_read_seq, updated_at) VALUES ($1, $2, $3, $4, to_timestamp(0))
         ON CONFLICT (conversation_id, participant_type, participant_id) DO UPDATE SET last_read_seq = LEAST(connect_schema.reads.last_read_seq, EXCLUDED.last_read_seq)`,
        [row.conversation_id, viewer.type, viewer.id, seq],
      );
      await db.query(
        `INSERT INTO connect_schema.conversation_prefs (conversation_id, participant_type, participant_id, marked_unread) VALUES ($1, $2, $3, true)
         ON CONFLICT (conversation_id, participant_type, participant_id) DO UPDATE SET marked_unread = true, updated_at = now()`,
        [row.conversation_id, viewer.type, viewer.id],
      );
      await this.signalSelf(db, tenantId, viewer, row.conversation_id);
      return row.conversation_id;
    });
    const [view] = await this.chat.conversationViews(tenantId, viewer, [conversationId]);
    return { conversationId, unreadCount: view?.unreadCount ?? 0 };
  }

  /* --------------------------------- Tìm trên mọi hội thoại --------------------------------- */

  /**
   * Tìm tin chữ trên các hội thoại `conversationIds` (tầng gọi đưa danh sách hội thoại CỦA người gọi: khách = hội thoại mình là thành viên; nhân viên = danh sách
   * chat của mình + nhóm khách mình tham gia). Không phân biệt dấu ("bao gia" ra "báo giá"); bỏ tin đã thu hồi, đã "Xoá với tôi", trước mốc xoá lịch sử.
   */
  async search(tenantId: string, viewer: Viewer, conversationIds: readonly string[], query: { q?: unknown; before?: unknown; limit?: unknown }): Promise<ConnectMessageSearchPage> {
    const pattern = searchPattern(query.q);
    if (!pattern || conversationIds.length === 0) return { hits: [], hasMore: false, nextBefore: null };
    await this.throttle('search', tenantId, viewer);
    const db = await this.databases.pool(tenantId);
    const limit = Math.min(Math.max(Number(query.limit) || SEARCH_PAGE, 1), SEARCH_PAGE_MAX);
    let beforeSeq: number | null = null;
    if (typeof query.before === 'string' && isUuid(query.before)) {
      beforeSeq = Number((await db.query<{ seq: string }>(`SELECT seq::text FROM connect_schema.messages WHERE id = $1 AND conversation_id = ANY($2::uuid[])`, [query.before, conversationIds])).rows[0]?.seq ?? 0) || null;
    }
    const ready = await this.chat.actionsSchema.ready(tenantId, db);
    // Quyền riêng tư (W1): tin quá hạn tự xoá không tìm ra ở cả hai phía; khách bỏ tin cũ hơn mốc "Lưu lịch sử chat" của mình.
    const columns = await this.chat.privacy.columns(tenantId, db);
    const cutoff = await this.chat.privacy.cutoffFor(tenantId, db, viewer);
    // Tin đã mã hoá: ứng viên theo chỉ mục tìm kiếm mù (biến thể bỏ dấu), giải mã rồi lọc lại như cách cũ (bỏ dấu, chứa chuỗi con).
    const text = searchText(query.q) as string;
    const needle = foldQuickReplyText(text);
    const cipher = await store.messageCipher(db);
    const condition = blindSearchCondition({
      cipher, field: store.CONNECT_FIELDS.body, query: text, accentSensitive: false,
      tokensColumn: 'm.search_tokens', bodyColumn: 'm.body', plainPredicate: `${foldSql('m.body')} LIKE $4`, nextParam: 8,
    });
    const found = await collectSearchMatches<store.MessageRow>(
      async (after, size) =>
        store.openMessageRows(db, (await db.query<store.MessageRow>(
          `SELECT ${store.MESSAGE_COLUMNS_PREFIXED('m')} FROM connect_schema.messages m
             LEFT JOIN connect_schema.conversation_prefs p ON p.conversation_id = m.conversation_id AND p.participant_type = $1 AND p.participant_id = $2
            WHERE m.conversation_id = ANY($3::uuid[]) AND m.deleted_at IS NULL AND m.kind = 'text' AND m.seq > coalesce(p.cleared_seq, 0)
              AND ${condition.sql} AND ($5::bigint IS NULL OR m.seq < $5)${notHiddenSql(ready, 'm', '$1', '$2')}
              AND ${liveMessageSql('m', columns)} AND ($7::timestamptz IS NULL OR m.created_at >= $7)
            ORDER BY m.seq DESC LIMIT $6`,
          [viewer.type, viewer.id, conversationIds, pattern, after ? Number(after.seq) : beforeSeq, size, cutoff, ...condition.params],
        )).rows),
      (row) => foldQuickReplyText(row.body).includes(needle),
      limit,
    );
    const hasMore = found.hasMore;
    const page = found.rows;
    const views = await this.chat.messageViews(tenantId, viewer, page);
    const refs = await this.conversationRefs(tenantId, viewer, page.map((row) => row.conversation_id));
    return {
      hits: page.map((row, index) => ({ message: views[index], conversation: refs.get(row.conversation_id) ?? { id: row.conversation_id, kind: 'direct', title: 'Cuộc trò chuyện' } })),
      hasMore,
      nextBefore: hasMore ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /**
   * Tìm TỆP theo tên trên các hội thoại `conversationIds` (cùng phạm vi với {@link search}), như tab "File" của chat nội bộ: xét {@link CONNECT_FILE_SEARCH_SCAN}
   * tệp mới nhất, giải mã tên rồi so KHÔNG phân biệt dấu theo từ ("thong bao" ra "Thong_Bao_Ford.docx"). Bỏ tin đã thu hồi, đã "Xoá với tôi", trước mốc xoá
   * lịch sử phía mình, quá hạn tự xoá và (khách) ngoài mốc "Lưu lịch sử chat".
   */
  async searchFiles(tenantId: string, viewer: Viewer, conversationIds: readonly string[], query: { q?: unknown; limit?: unknown }): Promise<ConnectFileSearchPage> {
    const text = searchText(query.q);
    if (!text || conversationIds.length === 0) return { hits: [], hasMore: false };
    await this.throttle('search', tenantId, viewer);
    const db = await this.databases.pool(tenantId);
    const limit = Math.min(Math.max(Number(query.limit) || CONNECT_FILE_SEARCH_PAGE, 1), CONNECT_FILE_SEARCH_PAGE_MAX);
    const ready = await this.chat.actionsSchema.ready(tenantId, db);
    const columns = await this.chat.privacy.columns(tenantId, db);
    const cutoff = await this.chat.privacy.cutoffFor(tenantId, db, viewer);
    const rows = await store.openAttachmentRows(db, (await db.query<{
      id: string; message_id: string; conversation_id: string; file_name: string; content_type: string; size_bytes: string; is_image: boolean;
      sender_type: 'staff' | 'customer' | 'system'; sender_id: string | null; sender_name: string; created_at: Date;
    }>(
      `SELECT a.id, a.message_id, m.conversation_id, a.file_name, a.content_type, a.size_bytes::text, a.is_image, m.sender_type, m.sender_id, m.sender_name, m.created_at
         FROM connect_schema.attachments a
         JOIN connect_schema.messages m ON m.id = a.message_id
         LEFT JOIN connect_schema.conversation_prefs p ON p.conversation_id = m.conversation_id AND p.participant_type = $1 AND p.participant_id = $2
        WHERE m.conversation_id = ANY($3::uuid[]) AND a.completed AND m.deleted_at IS NULL AND m.seq > coalesce(p.cleared_seq, 0)
          AND ${liveMessageSql('m', columns)} AND ($4::timestamptz IS NULL OR m.created_at >= $4)${notHiddenSql(ready, 'm', '$1', '$2')}
        ORDER BY m.created_at DESC, a.id
        LIMIT $5`,
      [viewer.type, viewer.id, conversationIds, cutoff, CONNECT_FILE_SEARCH_SCAN],
    )).rows);
    const matched: typeof rows = [];
    for (const row of rows) {
      if (!containsFoldedWords(row.file_name, text)) continue;
      matched.push(row);
      if (matched.length > limit) break;
    }
    const page = matched.slice(0, limit);
    const refs = await this.conversationRefs(tenantId, viewer, page.map((row) => row.conversation_id));
    // Tên người gửi lưu sẵn trên tin (như `senderName` của tin nhắn), không mã hoá.
    const hits: ConnectFileSearchHit[] = page.map((row) => ({
      conversation: refs.get(row.conversation_id) ?? { id: row.conversation_id, kind: 'direct', title: 'Cuộc trò chuyện' },
      messageId: row.message_id,
      senderId: row.sender_id ?? '',
      senderType: row.sender_type,
      senderName: row.sender_name,
      createdAt: store.iso(row.created_at) as string,
      attachment: store.attachmentDto(row),
    }));
    return { hits, hasMore: matched.length > limit };
  }

  /** Hội thoại khách của nhân viên để tìm: danh sách chat của mình (tầng gọi đưa vào) + nhóm khách mình là thành viên. */
  async staffSearchScope(tenantId: string, userId: string, chatListIds: readonly string[]): Promise<string[]> {
    const db = await this.databases.pool(tenantId);
    const groups = await db.query<{ id: string }>(
      `SELECT c.id FROM connect_schema.conversations c JOIN connect_schema.participants gp ON gp.conversation_id = c.id AND gp.participant_type = 'staff' AND gp.participant_id = $1 AND gp.left_at IS NULL
        WHERE c.kind = 'group' ORDER BY coalesce(c.last_message_at, c.created_at) DESC LIMIT 200`,
      [userId],
    );
    return [...new Set([...chatListIds, ...groups.rows.map((row) => row.id)])];
  }

  /* ------------------------------------ Cấu hình tin nhắn ------------------------------------ */

  /** Khách CHỈ biết thời hạn thu hồi (để ẩn/tắt mục "Thu hồi với mọi người"). */
  async customerSettings(tenantId: string): Promise<CustomerMessageSettingsView> {
    const settings = await readMessageSettings(await this.databases.pool(tenantId));
    return { recallWindowMinutes: settings.recallWindowMinutes };
  }

  async staffSettings(ctx: StaffMessageContext): Promise<StaffMessageSettingsView> {
    const settings = await readMessageSettings(await this.databases.pool(ctx.tenantId));
    return { ...settings, canConfigure: ctx.canConfigure, canRecallLate: ctx.canRecallLate, canManageSharedQuickReplies: ctx.canManageShared };
  }

  /** Đổi cấu hình (chỉ quản trị công ty); giá trị ngoài khoảng là 400, DB chưa chạy 0074 là 409 "chưa cập nhật CSDL". Có nhật ký. */
  async updateSettings(ctx: StaffMessageContext, patch: Partial<Record<keyof ConnectMessageSettings, unknown>>): Promise<StaffMessageSettingsView> {
    if (!ctx.canConfigure) throw new ForbiddenException('Chỉ quản trị công ty được đổi cấu hình này.');
    const saved = await this.databases.transaction(ctx.tenantId, async (db) => {
      if (!(await messageSettingsColumnsReady(db))) throw new ConflictException('Máy chủ chưa cập nhật CSDL cho cấu hình tin nhắn (migration 0074). Vui lòng thử lại sau.');
      const current = await readMessageSettings(db);
      const { settings, invalid } = mergeMessageSettings(current, patch);
      if (invalid.length > 0) throw new BadRequestException(`Giá trị không hợp lệ: ${invalid.join(', ')}.`);
      await writeMessageSettings(db, settings, ctx.viewer.id);
      await store.audit(db, { actorType: 'staff', actorId: ctx.viewer.id, action: 'settings.messages', targetType: 'settings', detail: { ...settings } });
      return settings;
    });
    return { ...saved, canConfigure: ctx.canConfigure, canRecallLate: ctx.canRecallLate, canManageSharedQuickReplies: ctx.canManageShared };
  }

  /* -------------------------------- Mẫu trả lời nhanh (nhân viên) -------------------------------- */

  private quickReplyDto(ctx: StaffMessageContext, row: QuickReplyRow): ConnectQuickReply {
    return {
      id: row.id, scope: row.scope, title: row.title, body: row.body, shortcut: row.shortcut, updatedAt: store.iso(row.updated_at) as string,
      canEdit: row.scope === 'shared' ? ctx.canManageShared : row.owner_user_id === ctx.viewer.id,
    };
  }

  /** Mẫu dùng chung + mẫu riêng của mình; `q` lọc theo tên/từ gõ tắt/nội dung (không dấu). */
  async quickReplies(ctx: StaffMessageContext, q?: unknown): Promise<ConnectQuickReplyList> {
    const db = await this.databases.pool(ctx.tenantId);
    if (!(await this.chat.actionsSchema.ready(ctx.tenantId, db))) return { items: [], canManageShared: ctx.canManageShared };
    const needle = typeof q === 'string' ? foldQuickReplyText(q.trim()).slice(0, 80) : '';
    const rows = (await listQuickReplies(db, ctx.viewer.id)).filter((row) => !needle || foldQuickReplyText(`${row.shortcut ?? ''} ${row.title} ${row.body}`).includes(needle));
    return { items: rows.map((row) => this.quickReplyDto(ctx, row)), canManageShared: ctx.canManageShared };
  }

  async createQuickReply(ctx: StaffMessageContext, body: SaveQuickReplyBody): Promise<ConnectQuickReply> {
    const shared = body?.shared === true;
    if (shared && !ctx.canManageShared) throw new ForbiddenException('Bạn chưa được cấp quyền quản lý mẫu trả lời dùng chung.');
    const input = cleanQuickReplyInput(body, false);
    await this.throttle('template', ctx.tenantId, ctx.viewer);
    return this.databases.transaction(ctx.tenantId, async (db) => {
      await this.requireReady(ctx.tenantId, db);
      const settings = await readMessageSettings(db);
      const max = shared ? settings.quickReplySharedMax : settings.quickReplyPersonalMax;
      if ((await countQuickReplies(db, shared ? 'shared' : 'personal', ctx.viewer.id)) >= max) {
        throw new ConflictException(shared ? `Công ty đã có tối đa ${max} mẫu dùng chung.` : `Bạn đã có tối đa ${max} mẫu riêng.`);
      }
      let row: QuickReplyRow;
      try {
        row = (await db.query<QuickReplyRow>(
          `INSERT INTO connect_schema.quick_replies (scope, owner_user_id, title, body, shortcut, created_by, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $6)
           RETURNING id, scope, owner_user_id, title, body, shortcut, updated_at`,
          [shared ? 'shared' : 'personal', shared ? null : ctx.viewer.id, input.title, input.body, input.shortcut ?? null, ctx.viewer.id],
        )).rows[0];
      } catch (error) {
        if (isUniqueViolation(error)) throw new ConflictException(`Từ gõ tắt "/${input.shortcut}" đã có ở một mẫu khác.`);
        throw error;
      }
      if (shared) await store.audit(db, { actorType: 'staff', actorId: ctx.viewer.id, action: 'quick-reply.create', targetType: 'quick_reply', targetId: row.id, detail: { title: row.title, shortcut: row.shortcut } });
      return this.quickReplyDto(ctx, row);
    });
  }

  private async editableQuickReply(ctx: StaffMessageContext, db: store.Db, id: string): Promise<QuickReplyRow> {
    const row = await quickReplyById(db, requireUuid(id, 'Mã mẫu'));
    // Mẫu riêng của người khác: như không tồn tại.
    if (!row || (row.scope === 'personal' && row.owner_user_id !== ctx.viewer.id)) throw new NotFoundException('Không tìm thấy mẫu trả lời.');
    if (row.scope === 'shared' && !ctx.canManageShared) throw new ForbiddenException('Bạn chưa được cấp quyền quản lý mẫu trả lời dùng chung.');
    return row;
  }

  async updateQuickReply(ctx: StaffMessageContext, id: string, body: Partial<SaveQuickReplyBody>): Promise<ConnectQuickReply> {
    const input = cleanQuickReplyInput(body, true);
    await this.throttle('template', ctx.tenantId, ctx.viewer);
    return this.databases.transaction(ctx.tenantId, async (db) => {
      await this.requireReady(ctx.tenantId, db);
      const current = await this.editableQuickReply(ctx, db, id);
      let row: QuickReplyRow;
      try {
        row = (await db.query<QuickReplyRow>(
          `UPDATE connect_schema.quick_replies SET title = $2, body = $3, shortcut = $4, updated_by = $5, updated_at = now() WHERE id = $1
           RETURNING id, scope, owner_user_id, title, body, shortcut, updated_at`,
          [current.id, input.title ?? current.title, input.body ?? current.body, input.shortcut === undefined ? current.shortcut : input.shortcut, ctx.viewer.id],
        )).rows[0];
      } catch (error) {
        if (isUniqueViolation(error)) throw new ConflictException(`Từ gõ tắt "/${input.shortcut}" đã có ở một mẫu khác.`);
        throw error;
      }
      if (row.scope === 'shared') await store.audit(db, { actorType: 'staff', actorId: ctx.viewer.id, action: 'quick-reply.update', targetType: 'quick_reply', targetId: row.id, detail: { title: row.title, shortcut: row.shortcut } });
      return this.quickReplyDto(ctx, row);
    });
  }

  async deleteQuickReply(ctx: StaffMessageContext, id: string): Promise<void> {
    await this.throttle('template', ctx.tenantId, ctx.viewer);
    await this.databases.transaction(ctx.tenantId, async (db) => {
      await this.requireReady(ctx.tenantId, db);
      const row = await this.editableQuickReply(ctx, db, id);
      await db.query(`UPDATE connect_schema.quick_replies SET deleted_at = now(), updated_by = $2, updated_at = now() WHERE id = $1`, [row.id, ctx.viewer.id]);
      if (row.scope === 'shared') await store.audit(db, { actorType: 'staff', actorId: ctx.viewer.id, action: 'quick-reply.delete', targetType: 'quick_reply', targetId: row.id, detail: { title: row.title } });
    });
  }
}
