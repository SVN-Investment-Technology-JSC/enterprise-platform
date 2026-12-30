import { CONNECT_CRM_DEFAULT_SETTINGS, normalizePortalPermissions, type ConnectCrmSettings, type ConnectErpCard, type ConnectPortalPermission } from '@enterprise-platform/contracts-connect';
import { isMissingColumn, isMissingRelation, MESSAGE_COLUMNS, messageCipher, openMessageRow, sealMessageBody, type Db, type MessageRow } from './connect-store.js';
import { schemaReady } from '@enterprise-platform/adapter-database';

/**
 * SQL riêng của phần Connect ↔ CRM (W4). Đọc cột mới qua `to_jsonb(...)` để api chạy được trên DB chưa chạy 0071/0076 (coi như chưa gắn CRM, chưa có cài đặt);
 * ghi vào cột/bảng mới thì kiểm trước (`ensureCrmColumns`) và báo 503 rõ ràng.
 */

export interface AccountCrmRow {
  readonly id: string;
  readonly displayName: string;
  readonly status: string;
  readonly crmCustomerId: string | null;
  readonly crmContactId: string | null;
  readonly portalPermissions: ConnectPortalPermission[];
  readonly promotionsOptOut: boolean;
}

const ACCOUNT_CRM_SQL = `SELECT a.id, a.display_name, a.status,
         to_jsonb(a)->>'crm_customer_id' AS crm_customer_id, to_jsonb(a)->>'crm_contact_id' AS crm_contact_id,
         to_jsonb(a)->'portal_permissions' AS portal_permissions, coalesce((to_jsonb(a)->>'promotions_opt_out')::boolean, false) AS promotions_opt_out
    FROM connect_schema.customer_accounts a`;

interface AccountCrmDbRow {
  id: string;
  display_name: string;
  status: string;
  crm_customer_id: string | null;
  crm_contact_id: string | null;
  portal_permissions: unknown;
  promotions_opt_out: boolean;
}

function toAccount(row: AccountCrmDbRow): AccountCrmRow {
  return {
    id: row.id,
    displayName: row.display_name,
    status: row.status,
    crmCustomerId: row.crm_customer_id,
    crmContactId: row.crm_contact_id,
    portalPermissions: normalizePortalPermissions(row.portal_permissions),
    promotionsOptOut: Boolean(row.promotions_opt_out),
  };
}

export async function accountCrm(db: Db, accountId: string): Promise<AccountCrmRow | null> {
  const row = (await db.query<AccountCrmDbRow>(`${ACCOUNT_CRM_SQL} WHERE a.id = $1`, [accountId])).rows[0];
  return row ? toAccount(row) : null;
}

export async function accountsCrm(db: Db, accountIds: readonly string[]): Promise<AccountCrmRow[]> {
  if (accountIds.length === 0) return [];
  return (await db.query<AccountCrmDbRow>(`${ACCOUNT_CRM_SQL} WHERE a.id = ANY($1::uuid[])`, [accountIds])).rows.map(toAccount);
}

/** Tài khoản khách (đang hoạt động, đã vào) gắn với các khách hàng CRM. */
export async function accountsOfCrmCustomers(db: Db, crmCustomerIds: readonly string[] | null): Promise<AccountCrmRow[]> {
  try {
    const rows = (await db.query<AccountCrmDbRow>(
      `${ACCOUNT_CRM_SQL} WHERE a.status = 'active' AND (to_jsonb(a)->>'crm_customer_id') IS NOT NULL
          AND ($1::uuid[] IS NULL OR (to_jsonb(a)->>'crm_customer_id')::uuid = ANY($1::uuid[]))
        ORDER BY a.created_at`,
      [crmCustomerIds],
    )).rows;
    return rows.map(toAccount);
  } catch (error) {
    if (isMissingColumn(error)) return [];
    throw error;
  }
}

/** DB đã chạy migration cần cho thao tác ghi (0071: cột liên kết; 0076: bảng thẻ/khuyến mãi). */
export async function hasRelation(db: Db, relation: string): Promise<boolean> {
  // Nhớ trong tiến trình theo DB (có rồi thì nhớ mãi, chưa có thì hỏi lại sau 30 giây).
  return schemaReady(db, `SELECT to_regclass($1)::text AS r`, [relation]);
}

export async function hasConnectColumn(db: Db, table: string, column: string): Promise<boolean> {
  return schemaReady(
    db,
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'connect_schema' AND table_name = $1 AND column_name = $2) AS ready`,
    [table, column],
  );
}

export async function setAccountCrm(db: Db, accountId: string, link: { crmCustomerId: string | null; crmContactId: string | null; permissions: readonly ConnectPortalPermission[] }): Promise<void> {
  await db.query(
    `UPDATE connect_schema.customer_accounts SET crm_customer_id = $2, crm_contact_id = $3, portal_permissions = $4::text[], updated_at = now() WHERE id = $1`,
    [accountId, link.crmCustomerId, link.crmContactId, link.permissions],
  );
}

/** Gắn CRM CHỈ khi tài khoản chưa gắn (tự gắn theo SĐT không đè liên kết có sẵn, kể cả khi hai yêu cầu chạy cùng lúc); trả `true` nếu đã ghi. */
export async function setAccountCrmIfUnlinked(db: Db, accountId: string, link: { crmCustomerId: string; crmContactId: string | null; permissions: readonly ConnectPortalPermission[] }): Promise<boolean> {
  const result = await db.query(
    `UPDATE connect_schema.customer_accounts SET crm_customer_id = $2, crm_contact_id = $3, portal_permissions = $4::text[], updated_at = now()
      WHERE id = $1 AND crm_customer_id IS NULL AND status = 'active'`,
    [accountId, link.crmCustomerId, link.crmContactId, link.permissions],
  );
  return (result.rowCount ?? 0) === 1;
}

export async function setAccountPermissions(db: Db, accountId: string, permissions: readonly ConnectPortalPermission[]): Promise<void> {
  await db.query(`UPDATE connect_schema.customer_accounts SET portal_permissions = $2::text[], updated_at = now() WHERE id = $1`, [accountId, permissions]);
}

/** Gắn CRM lên lời mời (các lời mời còn hiệu lực của tài khoản, hoặc một lời mời cụ thể). */
export async function setInvitationCrm(db: Db, where: { invitationId?: string; accountId?: string }, link: { crmCustomerId: string; crmContactId: string | null; permissions: readonly ConnectPortalPermission[]; label: string | null }): Promise<void> {
  const label = (await hasConnectColumn(db, 'customer_invitations', 'crm_customer_label')) ? ', crm_customer_label = $5' : '';
  const params: unknown[] = [where.invitationId ?? null, where.accountId ?? null, link.crmCustomerId, link.crmContactId, ...(label ? [link.label] : [])];
  await db.query(
    `UPDATE connect_schema.customer_invitations SET crm_customer_id = $3, crm_contact_id = $4, portal_permissions = $${label ? 6 : 5}::text[]${label}
      WHERE (($1::uuid IS NOT NULL AND id = $1::uuid) OR ($2::uuid IS NOT NULL AND account_id = $2::uuid AND revoked_at IS NULL AND expires_at > now()))`,
    [...params, link.permissions],
  );
}

/** Nhãn CRM của lời mời (trang mời công khai). */
export async function invitationCrmLabel(db: Db, invitationId: string): Promise<string | null> {
  const row = (await db.query<{ label: string | null }>(`SELECT to_jsonb(i)->>'crm_customer_label' AS label FROM connect_schema.customer_invitations i WHERE i.id = $1`, [invitationId])).rows[0];
  return row?.label ?? null;
}

/* ----------------------------------------------- Hội thoại gắn đơn, hội thoại chính ----------------------------------------------- */

/** Nhóm gắn các đơn mà một người (khách/nhân viên) đang là thành viên. */
export async function orderGroups(db: Db, orderIds: readonly string[], participant: { type: 'staff' | 'customer'; id: string } | null): Promise<Array<{ id: string; crm_order_id: string }>> {
  if (orderIds.length === 0) return [];
  try {
    return (await db.query<{ id: string; crm_order_id: string }>(
      `SELECT c.id, (to_jsonb(c)->>'crm_order_id') AS crm_order_id FROM connect_schema.conversations c
        WHERE c.kind = 'group' AND c.dissolved_at IS NULL AND (to_jsonb(c)->>'crm_order_id')::uuid = ANY($1::uuid[])
          AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM connect_schema.participants p WHERE p.conversation_id = c.id AND p.participant_type = $2 AND p.participant_id = $3::uuid AND p.left_at IS NULL))
        ORDER BY c.created_at`,
      [orderIds, participant?.type ?? null, participant?.id ?? null],
    )).rows;
  } catch (error) {
    if (isMissingColumn(error)) return [];
    throw error;
  }
}

/** Hội thoại chính (1-1 với doanh nghiệp, không phải hội thoại riêng của một nhân viên) của các tài khoản. */
export async function mainConversations(db: Db, accountIds: readonly string[]): Promise<Array<{ id: string; customer_id: string; assigned_user_id: string | null }>> {
  if (accountIds.length === 0) return [];
  return (await db.query<{ id: string; customer_id: string; assigned_user_id: string | null }>(
    `SELECT id, customer_id, assigned_user_id FROM connect_schema.conversations WHERE kind = 'direct' AND peer_staff_id IS NULL AND customer_id = ANY($1::uuid[]) ORDER BY last_message_at DESC NULLS LAST`,
    [accountIds],
  )).rows;
}

export async function setConversationOrder(db: Db, conversationId: string, orderId: string): Promise<void> {
  await db.query(`UPDATE connect_schema.conversations SET crm_order_id = $2, updated_at = now() WHERE id = $1`, [conversationId, orderId]);
}

/* ------------------------------------------------------------- Tin thẻ ------------------------------------------------------------- */

/** Ngữ cảnh nội bộ lưu kèm thẻ trong `messages.erp_card` (KHÔNG trả cho ai, bỏ khi dựng DTO): khách hàng CRM của thẻ, đơn đã đóng. */
export interface ErpCardContext {
  readonly crmCustomerId?: string | null;
  readonly closed?: boolean;
  readonly promotionId?: string | null;
}

export type StoredErpCard = ConnectErpCard & { readonly _ctx?: ErpCardContext };

/** Bỏ phần ngữ cảnh nội bộ trước khi đưa thẻ ra DTO. */
export function publicCard(value: unknown): ConnectErpCard | null {
  if (!value || typeof value !== 'object') return null;
  const { _ctx, ...card } = value as StoredErpCard;
  void _ctx;
  return card as ConnectErpCard;
}

export const ERP_CARD_COLUMNS = `${MESSAGE_COLUMNS}, erp_card`;

export async function insertCardMessage(
  db: Db,
  input: { conversationId: string; senderType: 'staff' | 'customer' | 'system'; senderId: string | null; senderName: string; body: string; card: StoredErpCard; replyToId?: string | null },
): Promise<MessageRow & { erp_card: StoredErpCard }> {
  const result = await db.query<MessageRow & { erp_card: StoredErpCard }>(
    `INSERT INTO connect_schema.messages (conversation_id, sender_type, sender_id, sender_name, body, kind, reply_to_id, mentions, erp_card)
     VALUES ($1, $2, $3, $4, $5, 'erp_card', $6, '{}'::uuid[], $7::jsonb) RETURNING ${ERP_CARD_COLUMNS}`,
    [input.conversationId, input.senderType, input.senderId, input.senderName, sealMessageBody(await messageCipher(db), input.body, 'erp_card').body, input.replyToId ?? null, JSON.stringify(input.card)],
  );
  return (await openMessageRow(db, result.rows[0])) as MessageRow & { erp_card: StoredErpCard };
}

export async function cardMessage(db: Db, conversationId: string, messageId: string): Promise<(MessageRow & { erp_card: StoredErpCard | null }) | null> {
  const result = await db.query<MessageRow & { erp_card: StoredErpCard | null }>(
    `SELECT ${MESSAGE_COLUMNS}, to_jsonb(m)->'erp_card' AS erp_card FROM connect_schema.messages m WHERE m.conversation_id = $1 AND m.id = $2`,
    [conversationId, messageId],
  );
  return openMessageRow(db, result.rows[0]);
}

/** Thẻ của các tin (dựng DTO): chỉ khi có tin `erp_card`; DB chưa có cột thì rỗng. */
export async function cardsOfMessages(db: Db, messageIds: readonly string[]): Promise<Map<string, StoredErpCard>> {
  const map = new Map<string, StoredErpCard>();
  if (messageIds.length === 0) return map;
  const rows = (await db.query<{ id: string; erp_card: StoredErpCard | null }>(`SELECT m.id, to_jsonb(m)->'erp_card' AS erp_card FROM connect_schema.messages m WHERE m.id = ANY($1::uuid[])`, [messageIds])).rows;
  for (const row of rows) if (row.erp_card) map.set(row.id, row.erp_card);
  return map;
}

export async function updateCard(db: Db, messageId: string, card: StoredErpCard): Promise<void> {
  const body = card.title ? `${card.code} · ${card.title}`.slice(0, 200) : card.code;
  await db.query(`UPDATE connect_schema.messages SET erp_card = $2::jsonb, body = $3, updated_at = now() WHERE id = $1`, [messageId, JSON.stringify(card), sealMessageBody(await messageCipher(db), body, 'erp_card').body]);
}

/** Mọi tin thẻ của một bản ghi ERP (để làm mới): tin mới nhất trước, giới hạn. */
export async function cardsOfRecord(db: Db, source: string, recordId: string, limit = 200): Promise<Array<{ id: string; conversation_id: string; erp_card: StoredErpCard }>> {
  return (await db.query<{ id: string; conversation_id: string; erp_card: StoredErpCard }>(
    `SELECT id, conversation_id, erp_card FROM connect_schema.messages WHERE kind = 'erp_card' AND erp_card ->> 'source' = $1 AND erp_card ->> 'recordId' = $2 AND deleted_at IS NULL
      ORDER BY seq DESC LIMIT $3`,
    [source, recordId, limit],
  )).rows;
}

/** Bản ghi có thẻ còn mở cần quét làm mới (đơn chưa đóng, thanh toán chưa chốt, bảo hành, hợp đồng) trong `days` ngày gần đây. */
export async function openCardRecords(db: Db, sources: readonly string[], days: number, limit: number): Promise<Array<{ source: string; record_id: string; crm_customer_id: string | null }>> {
  try {
    return (await db.query<{ source: string; record_id: string; crm_customer_id: string | null }>(
      `SELECT erp_card ->> 'source' AS source, erp_card ->> 'recordId' AS record_id, max(erp_card -> '_ctx' ->> 'crmCustomerId') AS crm_customer_id
         FROM connect_schema.messages
        WHERE kind = 'erp_card' AND deleted_at IS NULL AND created_at > now() - ($3 || ' days')::interval
          AND erp_card ->> 'source' = ANY($1::text[]) AND coalesce((erp_card -> '_ctx' ->> 'closed')::boolean, false) = false AND erp_card -> 'resolved' IS NULL
        GROUP BY 1, 2 ORDER BY max(created_at) DESC LIMIT $2`,
      [sources, limit, String(days)],
    )).rows;
  } catch (error) {
    if (isMissingColumn(error)) return [];
    throw error;
  }
}

/* ---------------------------------------------------------- Nút đã bấm ---------------------------------------------------------- */

export interface CardActionRow {
  readonly message_id: string;
  readonly source: string;
  readonly record_id: string;
  readonly action_id: string;
  readonly note: string | null;
  readonly actor_name: string;
  readonly created_at: Date;
}

export async function insertCardAction(
  db: Db,
  input: { messageId: string; conversationId: string; source: string; recordId: string; actionId: string; note: string | null; actorType: 'staff' | 'customer'; actorId: string; actorName: string; crmCustomerId: string | null },
): Promise<boolean> {
  const result = await db.query(
    `INSERT INTO connect_schema.erp_card_actions (message_id, conversation_id, source, record_id, action_id, note, actor_type, actor_id, actor_name, crm_customer_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (message_id) DO NOTHING`,
    [input.messageId, input.conversationId, input.source, input.recordId, input.actionId, input.note, input.actorType, input.actorId, input.actorName, input.crmCustomerId],
  );
  return (result.rowCount ?? 0) === 1;
}

/** Xác nhận / yêu cầu chỉnh sửa gần nhất theo từng bản ghi (tab Thanh toán của khách). */
export async function latestCardActions(db: Db, source: string, recordIds: readonly string[], crmCustomerId: string): Promise<CardActionRow[]> {
  if (recordIds.length === 0) return [];
  try {
    return (await db.query<CardActionRow>(
      `SELECT DISTINCT ON (record_id) message_id, source, record_id, action_id, note, actor_name, created_at FROM connect_schema.erp_card_actions
        WHERE source = $1 AND record_id = ANY($2::text[]) AND crm_customer_id = $3 ORDER BY record_id, created_at DESC`,
      [source, recordIds, crmCustomerId],
    )).rows;
  } catch (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
}

/* --------------------------------------------------------- Cài đặt --------------------------------------------------------- */

export async function crmSettings(db: Db): Promise<ConnectCrmSettings> {
  const row = (await db.query<{ value: Partial<ConnectCrmSettings> | null }>(`SELECT to_jsonb(s)->'crm_settings' AS value FROM connect_schema.settings s WHERE s.id = 1`).catch(() => ({ rows: [] as { value: Partial<ConnectCrmSettings> | null }[] }))).rows[0];
  return mergeCrmSettings(row?.value ?? null);
}

export function mergeCrmSettings(value: Partial<ConnectCrmSettings> | null): ConnectCrmSettings {
  const pick = (key: keyof ConnectCrmSettings, min: number, max: number) => {
    const raw = Number((value ?? {})[key]);
    return Number.isFinite(raw) && raw >= min && raw <= max ? Math.round(raw) : CONNECT_CRM_DEFAULT_SETTINGS[key];
  };
  return {
    promotionDailyMax: pick('promotionDailyMax', 0, 50),
    promotionMaxRecipients: pick('promotionMaxRecipients', 1, 20000),
    cardRefreshSeconds: pick('cardRefreshSeconds', 15, 86400),
    cardSweepMinutes: pick('cardSweepMinutes', 0, 1440),
  };
}

export async function saveCrmSettings(db: Db, settings: ConnectCrmSettings, userId: string): Promise<void> {
  await db.query(`UPDATE connect_schema.settings SET crm_settings = $1::jsonb, updated_by = $2, updated_at = now() WHERE id = 1`, [JSON.stringify(settings), userId]);
}
