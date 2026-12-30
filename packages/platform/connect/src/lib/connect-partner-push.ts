import { createHash } from 'node:crypto';
import { chatExternalNoticeTag } from '@enterprise-platform/contracts-chat';
import {
  CONNECT_PARTNER_NOTICE_EVENT,
  parsePartnerNotice,
  partnerItemId,
  partnerNoticeLink,
  type ConnectPartnerNoticePayload,
} from '@enterprise-platform/contracts-connect';
import { createIntegrationEvent, type IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import type { ChatPushDispatcher } from '@enterprise-platform/platform-chat/push';
import type { Pool } from 'pg';

/*
 * THÔNG BÁO CHO NGƯỜI DÙNG ERP LÀ KHÁCH CỦA DOANH NGHIỆP KHÁC (cầu nối tài khoản ERP, docs/connect-tai-khoan-erp.md mục 3.3).
 *
 * Đường đi: worker của B gửi đẩy cho khách như mọi khách (`ConnectPushDispatcher`) → với các khách ĐƯỢC BÁO mà đứng sau là một người dùng ERP (liên kết platform 0043 còn
 * hiệu lực, danh tính và công ty A còn hoạt động) → phát `connect.partner.notice` với tenant = A (chữ dựng sẵn ở B, đúng cài đặt ẩn xem trước) → worker của A gửi Web Push
 * tới trình duyệt ERP của người đó (đăng ký Web Push của chat nội bộ ở DB của A), realtime-api báo trợ lý máy tính của người đó. Không gửi FCM: app điện thoại đã nhận FCM
 * của B qua thiết bị đăng ký bằng cầu nối. Bấm mở `/dashboard#chat/khach/p~<mã B>~<id>`.
 */

export { CONNECT_PARTNER_NOTICE_EVENT } from '@enterprise-platform/contracts-connect';

/** Khoá nguồn hội thoại ngoài của khung chat ERP (`CONNECT_CHAT_LIST_SOURCE`): cùng thẻ với thông báo trang tự tạo nên không trùng. */
const CHAT_SOURCE_KEY = 'connect';
const missingTable = (error: unknown): boolean => typeof error === 'object' && error !== null && (error as { code?: string }).code === '42P01';

export interface PartnerPushRecipient {
  /** Tài khoản khách ở doanh nghiệp B. */
  readonly accountId: string;
  /** Công ty A và người dùng ERP đứng sau. */
  readonly tenantId: string;
  readonly userId: string;
}

/**
 * Người dùng ERP đứng sau các tài khoản khách `accountIds` của doanh nghiệp `tenantId` (DB nền tảng): liên kết chưa thu hồi, danh tính và tư cách khách còn hoạt động,
 * công ty A đang hoạt động và khác B. Chưa chạy platform 0043: rỗng.
 */
export async function partnerPushRecipients(platform: Pick<Pool, 'query'>, tenantId: string, accountIds: readonly string[]): Promise<PartnerPushRecipient[]> {
  if (accountIds.length === 0) return [];
  try {
    const result = await platform.query<{ account_id: string; tenant_id: string; user_id: string }>(
      `SELECT it.customer_account_id AS account_id, l.tenant_id, l.user_id
         FROM connect_platform_schema.connect_identity_tenants it
         JOIN connect_platform_schema.connect_identities i ON i.id = it.identity_id AND i.status = 'active'
         JOIN connect_platform_schema.connect_identity_erp_links l ON l.identity_id = it.identity_id AND l.revoked_at IS NULL
         JOIN tenancy_schema.tenants ta ON ta.id = l.tenant_id AND ta.status = 'active'
        WHERE it.tenant_id = $1::uuid AND it.status = 'active' AND it.customer_account_id = ANY($2::uuid[]) AND l.tenant_id <> $1::uuid`,
      [tenantId, [...new Set(accountIds)]],
    );
    return result.rows.map((r) => ({ accountId: r.account_id.toLowerCase(), tenantId: r.tenant_id.toLowerCase(), userId: r.user_id.toLowerCase() }));
  } catch (error) {
    if (missingTable(error)) return [];
    throw error;
  }
}

/** Mã sự kiện ổn định theo (sự kiện gốc, người nhận): hàng đợi của B thử lại thì A khử trùng được (IdempotentInbox theo mã sự kiện). */
export function partnerNoticeEventId(sourceEventId: string, tenantId: string, userId: string): string {
  const hex = createHash('sha256').update(`connect.partner.notice:${sourceEventId}:${tenantId}:${userId}`.toLowerCase()).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Sự kiện `connect.partner.notice` (tenant = A) cho từng khách được báo có người dùng ERP đứng sau; mỗi (sự kiện gốc, người dùng) một sự kiện. */
export function partnerNoticeEvents(input: {
  readonly source: { readonly id: string; readonly type: string; readonly tenantId: string };
  readonly tenant: { readonly code: string; readonly name: string };
  readonly conversationId: string;
  readonly notified: readonly { readonly accountId: string; readonly title: string; readonly body: string }[];
  readonly recipients: readonly PartnerPushRecipient[];
}): IntegrationEventEnvelope<ConnectPartnerNoticePayload>[] {
  const contentOf = new Map(input.notified.map((n) => [n.accountId.toLowerCase(), n]));
  const seen = new Set<string>();
  const events: IntegrationEventEnvelope<ConnectPartnerNoticePayload>[] = [];
  for (const recipient of input.recipients) {
    const content = contentOf.get(recipient.accountId);
    const key = `${recipient.tenantId}:${recipient.userId}`;
    if (!content || seen.has(key) || recipient.tenantId === input.source.tenantId.toLowerCase()) continue;
    seen.add(key);
    events.push(
      createIntegrationEvent<ConnectPartnerNoticePayload>({
        id: partnerNoticeEventId(input.source.id, recipient.tenantId, recipient.userId),
        type: CONNECT_PARTNER_NOTICE_EVENT,
        tenantId: recipient.tenantId,
        source: 'platform-connect',
        correlationId: input.source.id,
        causationId: input.source.id,
        payload: {
          userId: recipient.userId,
          tenantCode: input.tenant.code,
          tenantName: input.tenant.name,
          conversationId: input.conversationId.toLowerCase(),
          sourceEventId: input.source.id,
          kind: input.source.type === 'connect.notice' ? 'notice' : 'message',
          title: content.title,
          body: content.body,
        },
      }),
    );
  }
  return events;
}

/**
 * Worker của A nhận `connect.partner.notice`: Web Push tới trình duyệt ERP của đúng người dùng (cùng đăng ký và service worker `chat-sw.js` của chat nội bộ; trang đã có
 * trợ lý máy tính thì không đăng ký Web Push nên không trùng). Gói như tin khách của chat nội bộ (`external`), thẻ theo mục `p~<mã>~<id>`. Trả số máy đã gửi.
 */
export async function sendPartnerWebPush(web: Pick<ChatPushDispatcher, 'sendToUsers'> | null, db: unknown, raw: unknown): Promise<number> {
  const notice = parsePartnerNotice(raw);
  if (!notice || !web) return 0;
  const itemId = partnerItemId(notice.tenantCode, notice.conversationId);
  const outcome = await web.sendToUsers(db as never, [notice.userId], itemId, {
    type: 'chat.message',
    tag: chatExternalNoticeTag(CHAT_SOURCE_KEY, itemId),
    title: notice.title,
    body: notice.body,
    conversationId: itemId,
    external: true,
    url: partnerNoticeLink(notice.tenantCode, notice.conversationId),
    icon: '/brand-icon-192.png',
  });
  return outcome.sent;
}
