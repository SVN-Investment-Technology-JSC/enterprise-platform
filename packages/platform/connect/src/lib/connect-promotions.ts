import {
  CONNECT_CRM_PERMISSIONS,
  CONNECT_PROMOTION_CONTENT_MAX,
  CONNECT_PROMOTION_TITLE_MAX,
  erpCardPreviewText,
  type ConnectMessageSentPayload,
  type ConnectPromotionAudience,
  type ConnectPromotionSendResult,
  type ConnectPromotionView,
  type SendConnectPromotionBody,
} from '@enterprise-platform/contracts-connect';
import type { CrmPortalPromotion } from '@enterprise-platform/contracts-integration';
import { BadRequestException, ForbiddenException, HttpException, HttpStatus, ServiceUnavailableException } from '@nestjs/common';
import type { ConnectCrmPort } from './connect-crm-client.js';
import * as crmStore from './connect-crm-store.js';
import type { ConnectDatabases } from './connect-deps.js';
import { buildPromotionCard } from './connect-erp-cards.js';
import { writeMessageSent } from './connect-events.js';
import { isUuid } from './connect-messaging.js';
import { staffCan, type ConnectStaffService, type StaffPrincipal } from './connect-staff.service.js';
import * as store from './connect-store.js';

const BATCH = 50;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Kiểm và chuẩn hoá thân `POST promotions` (thuần, có test). */
export function cleanPromotionBody(body: SendConnectPromotionBody | undefined): { title: string; content: string; imageUrl: string | null; validFrom: string | null; validTo: string | null; crmPromotionId: string | null; audience: ConnectPromotionAudience } {
  const title = typeof body?.title === 'string' ? body.title.replace(/\s+/g, ' ').trim() : '';
  if (!title) throw new BadRequestException('Vui lòng nhập tiêu đề chương trình.');
  if (title.length > CONNECT_PROMOTION_TITLE_MAX) throw new BadRequestException(`Tiêu đề tối đa ${CONNECT_PROMOTION_TITLE_MAX} ký tự.`);
  const content = typeof body?.content === 'string' ? body.content.trim() : '';
  if (!content) throw new BadRequestException('Vui lòng nhập nội dung chương trình.');
  if (content.length > CONNECT_PROMOTION_CONTENT_MAX) throw new BadRequestException(`Nội dung tối đa ${CONNECT_PROMOTION_CONTENT_MAX} ký tự.`);
  const imageUrl = typeof body?.imageUrl === 'string' && body.imageUrl.trim() ? body.imageUrl.trim() : null;
  if (imageUrl && (!/^https:\/\/[^\s"'<>]+$/i.test(imageUrl) || imageUrl.length > 500)) throw new BadRequestException('Ảnh phải là đường dẫn https hợp lệ.');
  const date = (value: unknown, label: string): string | null => {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value !== 'string' || !DATE.test(value) || Number.isNaN(Date.parse(value))) throw new BadRequestException(`${label} không hợp lệ.`);
    return value;
  };
  const validFrom = date(body?.validFrom, 'Ngày bắt đầu');
  const validTo = date(body?.validTo, 'Ngày kết thúc');
  if (validFrom && validTo && validTo < validFrom) throw new BadRequestException('Ngày kết thúc phải sau ngày bắt đầu.');
  const crmPromotionId = body?.crmPromotionId ? (isUuid(body.crmPromotionId) ? body.crmPromotionId.toLowerCase() : (() => { throw new BadRequestException('Chương trình khuyến mãi CRM không hợp lệ.'); })()) : null;
  const audience = cleanAudience(body?.audience);
  return { title, content, imageUrl, validFrom, validTo, crmPromotionId, audience };
}

export function cleanAudience(value: unknown): ConnectPromotionAudience {
  const raw = (value ?? {}) as { kind?: unknown; groupIds?: unknown; crmCustomerIds?: unknown };
  const ids = (list: unknown): string[] => [...new Set((Array.isArray(list) ? list : []).filter(isUuid).map((id) => id.toLowerCase()))];
  if (raw.kind === 'all') return { kind: 'all' };
  if (raw.kind === 'groups') {
    const groupIds = ids(raw.groupIds);
    if (groupIds.length === 0) throw new BadRequestException('Chọn ít nhất một nhóm khách hàng.');
    return { kind: 'groups', groupIds };
  }
  if (raw.kind === 'customers') {
    const crmCustomerIds = ids(raw.crmCustomerIds);
    if (crmCustomerIds.length === 0) throw new BadRequestException('Chọn ít nhất một khách hàng.');
    return { kind: 'customers', crmCustomerIds };
  }
  throw new BadRequestException('Đối tượng nhận không hợp lệ.');
}

/**
 * "Thông báo chương trình khuyến mãi" (sơ đồ của user): nhân viên có `connect.promotion.send` soạn (tiêu đề, nội dung, ảnh, thời hạn, chương trình CRM
 * tuỳ chọn) và gửi tới khách đã gắn CRM: tất cả / theo nhóm khách hàng CRM / chọn từng khách. Mỗi tài khoản nhận MỘT thẻ `crm.promotion` ở kênh chính
 * (và thông báo đẩy như tin thường). Bỏ qua khách tắt nhận khuyến mãi, bị chặn, chưa vào. Hạn mức đợt/ngày và số khách/đợt cấu hình theo công ty.
 */
export class ConnectPromotions {
  constructor(
    private readonly databases: ConnectDatabases,
    private readonly staff: ConnectStaffService,
    private readonly crm: ConnectCrmPort,
  ) {}

  private async requireSender(p: StaffPrincipal): Promise<void> {
    await this.staff.requireAccess(p);
    if (!staffCan(p, CONNECT_CRM_PERMISSIONS.promotionSend)) throw new ForbiddenException('Bạn chưa được cấp quyền gửi thông báo khuyến mãi.');
  }

  private async ready(tenantId: string): Promise<store.Db> {
    const db = await this.databases.pool(tenantId);
    if (!(await crmStore.hasRelation(db, 'connect_schema.promotions'))) throw new ServiceUnavailableException('Cơ sở dữ liệu của công ty chưa được cập nhật cho thông báo khuyến mãi.');
    return db;
  }

  /** Tài khoản nhận (đang hoạt động, đã vào, không tắt khuyến mãi) và số bị bỏ qua. */
  private async recipients(tenantId: string, audience: ConnectPromotionAudience): Promise<{ accounts: crmStore.AccountCrmRow[]; skipped: number }> {
    const db = await this.databases.pool(tenantId);
    let crmIds: string[] | null = null;
    if (audience.kind === 'customers') crmIds = [...audience.crmCustomerIds];
    if (audience.kind === 'groups') crmIds = (await this.crm.internal<{ items: string[] }>(tenantId, 'customer-groups/customers', { groupIds: audience.groupIds.join(',') })).items;
    if (crmIds && crmIds.length === 0) return { accounts: [], skipped: 0 };
    const linked = await crmStore.accountsOfCrmCustomers(db, crmIds);
    const joined = new Set(
      linked.length === 0 ? [] : (await db.query<{ id: string }>(`SELECT id FROM connect_schema.customer_accounts WHERE id = ANY($1::uuid[]) AND joined_at IS NOT NULL`, [linked.map((a) => a.id)])).rows.map((r) => r.id),
    );
    const accounts = linked.filter((a) => a.status === 'active' && joined.has(a.id) && !a.promotionsOptOut);
    return { accounts, skipped: linked.length - accounts.length };
  }

  async preview(p: StaffPrincipal, audience: unknown): Promise<{ recipients: number; skipped: number }> {
    await this.requireSender(p);
    const { accounts, skipped } = await this.recipients(p.tenantId, cleanAudience(audience));
    return { recipients: accounts.length, skipped };
  }

  async list(p: StaffPrincipal): Promise<ConnectPromotionView[]> {
    await this.requireSender(p);
    const db = await this.ready(p.tenantId);
    const rows = (await db.query<{ id: string; title: string; content: string; image_url: string | null; valid_from: Date | string | null; valid_to: Date | string | null; crm_promotion: CrmPortalPromotion | null; audience: ConnectPromotionAudience; recipients: number; created_by_name: string; created_at: Date }>(
      `SELECT id, title, content, image_url, valid_from::text AS valid_from, valid_to::text AS valid_to, crm_promotion, audience, recipients, created_by_name, created_at FROM connect_schema.promotions ORDER BY created_at DESC LIMIT 50`,
    )).rows;
    return rows.map((row) => ({
      id: row.id, title: row.title, content: row.content, imageUrl: row.image_url, validFrom: row.valid_from ? String(row.valid_from).slice(0, 10) : null, validTo: row.valid_to ? String(row.valid_to).slice(0, 10) : null,
      crmPromotion: row.crm_promotion, audience: row.audience, recipients: row.recipients, createdByName: row.created_by_name, createdAt: store.iso(row.created_at) as string,
    }));
  }

  async send(p: StaffPrincipal, body: SendConnectPromotionBody | undefined): Promise<ConnectPromotionSendResult> {
    await this.requireSender(p);
    const input = cleanPromotionBody(body);
    if (!(await this.crm.enabled(p.tenantId))) throw new ServiceUnavailableException('Công ty chưa bật phân hệ Bán hàng (CRM).');
    const db = await this.ready(p.tenantId);
    const settings = await crmStore.crmSettings(db);
    const today = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM connect_schema.promotions WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh'`)).rows[0]?.n ?? 0;
    if (today >= settings.promotionDailyMax) throw new HttpException({ statusCode: HttpStatus.TOO_MANY_REQUESTS, message: `Công ty đã gửi đủ ${settings.promotionDailyMax} đợt thông báo khuyến mãi hôm nay. Đổi hạn mức ở Cài đặt Khách hàng.` }, HttpStatus.TOO_MANY_REQUESTS);
    const crmPromotion = input.crmPromotionId ? await this.crm.internal<CrmPortalPromotion>(p.tenantId, `promotions/${input.crmPromotionId}`) : null;
    const { accounts, skipped } = await this.recipients(p.tenantId, input.audience);
    if (accounts.length === 0) throw new BadRequestException('Không có khách nào nhận được thông báo (chưa gắn CRM, chưa vào hoặc đã tắt nhận khuyến mãi).');
    if (accounts.length > settings.promotionMaxRecipients) throw new BadRequestException(`Đợt này có ${accounts.length} khách, vượt hạn mức ${settings.promotionMaxRecipients} khách mỗi đợt.`);
    const promotionId = await this.databases.transaction(p.tenantId, async (tx) => {
      const row = (await tx.query<{ id: string }>(
        `INSERT INTO connect_schema.promotions (title, content, image_url, valid_from, valid_to, crm_promotion_id, crm_promotion, audience, created_by, created_by_name)
         VALUES ($1, $2, $3, $4::date, $5::date, $6, $7::jsonb, $8::jsonb, $9, $10) RETURNING id`,
        [input.title, input.content, input.imageUrl, input.validFrom, input.validTo, input.crmPromotionId, crmPromotion ? JSON.stringify(crmPromotion) : null, JSON.stringify(input.audience), p.userId, p.displayName],
      )).rows[0];
      await store.audit(tx, { actorType: 'staff', actorId: p.userId, action: 'promotion.send', targetType: 'promotion', targetId: row.id, detail: { audience: input.audience.kind, recipients: accounts.length } });
      return row.id;
    });
    const card = buildPromotionCard({ id: promotionId, title: input.title, content: input.content, imageUrl: input.imageUrl, validFrom: input.validFrom, validTo: input.validTo, crmPromotion }, new Date().toISOString());
    const excerpt = `🎁 ${erpCardPreviewText(card)}`.slice(0, 200);
    let sent = 0;
    for (let start = 0; start < accounts.length; start += BATCH) {
      const batch = accounts.slice(start, start + BATCH);
      sent += await this.databases.transaction(p.tenantId, async (tx) => {
        let count = 0;
        const mains = await crmStore.mainConversations(tx, batch.map((a) => a.id));
        for (const account of batch) {
          const main = mains.find((m) => m.customer_id === account.id);
          if (!main) continue;
          const exists = await tx.query(`SELECT 1 FROM connect_schema.promotion_deliveries WHERE promotion_id = $1 AND account_id = $2`, [promotionId, account.id]);
          if (exists.rowCount) continue;
          const message = await crmStore.insertCardMessage(tx, { conversationId: main.id, senderType: 'staff', senderId: p.userId, senderName: p.displayName, body: excerpt, card: { ...card, _ctx: { crmCustomerId: account.crmCustomerId, closed: true, promotionId } } });
          await store.touchConversationLast(tx, main.id, excerpt, message.created_at);
          await tx.query(`INSERT INTO connect_schema.promotion_deliveries (promotion_id, account_id, conversation_id, message_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [promotionId, account.id, main.id, message.id]);
          const payload: ConnectMessageSentPayload = {
            conversationId: main.id, messageId: message.id, conversationKind: 'direct', conversationTitle: null, senderType: 'staff', senderId: p.userId, senderName: p.displayName,
            excerpt, hasAttachments: false, customerRecipientIds: [account.id], mentionedIds: [], staffRecipientIds: [], recipientPermissions: [], deepLink: `/connect/${main.id}`,
          };
          await writeMessageSent(tx, p.tenantId, payload);
          count += 1;
        }
        return count;
      });
    }
    await db.query(`UPDATE connect_schema.promotions SET recipients = $2, skipped = $3 WHERE id = $1`, [promotionId, sent, skipped + (accounts.length - sent)]);
    return { id: promotionId, recipients: sent, skipped: skipped + (accounts.length - sent) };
  }
}
